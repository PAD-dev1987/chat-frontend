import React, { useEffect, useState } from "react";
import { Modal, Input, Radio, Select, Button, List, Tag, message } from "antd";
import {
  createGroup,
  getGroup,
  getUserById,
  listAuthUsers,
  findGroupMessages,
  addGroupMember,
  promoteGroupMember,
  removeGroupMember,
  findUsers,
  normalizeAuthUser,
  userDisplayName,
  userLoginLabel,
} from "../util/ApiUtil";

const useUserSearch = (excludeUserId) => {
  const [users, setUsers] = useState([]);
  const [searching, setSearching] = useState(false);
  const [timer, setTimer] = useState(null);

  const onSearch = (value) => {
    if (timer) {
      window.clearTimeout(timer);
    }
    const query = String(value || "").trim();
    if (!query) {
      setUsers([]);
      return;
    }
    const handle = window.setTimeout(() => {
      setSearching(true);
      findUsers(query)
        .then((list) => {
          setUsers(
            (list || []).filter(
              (user) => String(user.id) !== String(excludeUserId)
            )
          );
        })
        .catch(() => setUsers([]))
        .finally(() => setSearching(false));
    }, 300);
    setTimer(handle);
  };

  return { users, searching, onSearch, setUsers };
};

export function CreateGroupModal({ visible, currentUser, onClose, onCreated }) {
  const [name, setName] = useState("");
  const [type, setType] = useState("CLOSED");
  const [members, setMembers] = useState([]);
  const [loading, setLoading] = useState(false);
  const { users, searching, onSearch, setUsers } = useUserSearch(
    currentUser && currentUser.id
  );

  useEffect(() => {
    if (!visible) {
      setUsers([]);
      setMembers([]);
    }
  }, [visible, setUsers]);

  const handleCreate = () => {
    if (!name.trim()) {
      message.error("Введите название группы");
      return;
    }
    setLoading(true);
    createGroup({
      name: name.trim(),
      type,
      createdBy: String(currentUser.id),
      memberIds: members.map(String),
    })
      .then((group) => {
        message.success("Группа создана");
        onCreated(group);
        setName("");
        setType("CLOSED");
        setMembers([]);
        setUsers([]);
        onClose();
      })
      .catch((error) => {
        message.error(
          (error && error.message) || "Не удалось создать группу"
        );
      })
      .finally(() => setLoading(false));
  };

  const options = users.map((user) => ({
    label:
      (user.name || user.login || user.username) +
      " (@" +
      (user.login || user.username) +
      ")",
    value: user.id,
  }));

  return (
    <Modal
      title="Создать группу"
      visible={visible}
      onCancel={onClose}
      onOk={handleCreate}
      confirmLoading={loading}
      okText="Создать"
      cancelText="Отмена"
    >
      <Input
        placeholder="Название группы"
        value={name}
        onChange={(e) => setName(e.target.value)}
        style={{ marginBottom: 12 }}
      />
      <Radio.Group
        value={type}
        onChange={(e) => setType(e.target.value)}
        style={{ marginBottom: 12, display: "block" }}
      >
        <Radio value="OPEN">Открытая — вход по ссылке-приглашению</Radio>
        <Radio value="CLOSED">Закрытая — участников добавляет админ</Radio>
      </Radio.Group>
      {type === "OPEN" && (
        <p style={{ marginBottom: 12, color: "rgba(0,0,0,0.55)", fontSize: 13 }}>
          После создания ссылка появится в окне «Участники».
        </p>
      )}
      {type === "CLOSED" && (
        <Select
          mode="multiple"
          allowClear
          showSearch
          filterOption={false}
          placeholder="Введите логин для поиска участников"
          style={{ width: "100%" }}
          options={options}
          value={members}
          onChange={setMembers}
          onSearch={onSearch}
          notFoundContent={
            searching ? "Поиск..." : "Начните вводить логин"
          }
        />
      )}
    </Modal>
  );
}

export function GroupMembersModal({
  visible,
  groupId,
  currentUser,
  knownUsers,
  nameHints,
  onClose,
  onUpdated,
}) {
  const [details, setDetails] = useState(null);
  const [memberProfiles, setMemberProfiles] = useState({});
  const [selectedUser, setSelectedUser] = useState(undefined);
  const [loading, setLoading] = useState(false);
  const { users, searching, onSearch, setUsers } = useUserSearch(
    currentUser && currentUser.id
  );

  const isAdmin =
    details &&
    (details.myRole === "OWNER" || details.myRole === "ADMIN");
  const groupType = String((details && details.type) || "")
    .trim()
    .toUpperCase();
  const isOpenGroup = groupType === "OPEN";
  const inviteToken = (() => {
    if (!details) return "";
    if (details.inviteToken) return String(details.inviteToken);
    const link = String(details.inviteLink || "");
    const match = link.match(/\/invites\/([^/?#]+)/);
    return match ? match[1] : "";
  })();
  const inviteUrl = inviteToken
    ? window.location.origin + "/?join=" + encodeURIComponent(inviteToken)
    : "";

  const copyInviteLink = () => {
    if (!inviteUrl) {
      message.error("Ссылка приглашения недоступна");
      return;
    }

    const onCopied = () => message.success("Ссылка скопирована");
    const onFailed = () => message.error("Не удалось скопировать");

    const copyWithFallback = () => {
      try {
        const textarea = document.createElement("textarea");
        textarea.value = inviteUrl;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.top = "0";
        textarea.style.left = "0";
        textarea.style.width = "1px";
        textarea.style.height = "1px";
        textarea.style.padding = "0";
        textarea.style.border = "none";
        textarea.style.outline = "none";
        textarea.style.boxShadow = "none";
        textarea.style.background = "transparent";
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        textarea.setSelectionRange(0, inviteUrl.length);
        const ok = document.execCommand("copy");
        document.body.removeChild(textarea);
        if (ok) {
          onCopied();
        } else {
          onFailed();
        }
      } catch (e) {
        onFailed();
      }
    };

    if (
      window.isSecureContext &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      navigator.clipboard.writeText(inviteUrl).then(onCopied).catch(copyWithFallback);
      return;
    }

    copyWithFallback();
  };

  const findKnownUser = (userId) => {
    const id = String(userId);
    if (currentUser && String(currentUser.id) === id) {
      return normalizeAuthUser(currentUser, id);
    }
    const fromSearch = users.find((item) => String(item.id) === id);
    if (fromSearch) return normalizeAuthUser(fromSearch, id);
    const known = (knownUsers || []).find((item) => String(item.id) === id);
    if (known) return normalizeAuthUser(known, id);
    const hint = nameHints && nameHints[id];
    if (hint) {
      return normalizeAuthUser(
        { id, name: hint, login: "", username: "" },
        id
      );
    }
    return null;
  };

  const profileFromMember = (member) => {
    if (!member) return null;
    const id = String(member.userId);
    if (member.name || member.login || member.username) {
      return normalizeAuthUser(
        {
          id,
          name: member.name,
          login: member.login || member.username,
          username: member.username || member.login,
          profilePicture: member.profilePicture,
        },
        id
      );
    }
    return null;
  };

  const resolveMemberProfiles = (members) => {
    const next = {};
    const missing = [];

    (members || []).forEach((member) => {
      const id = String(member.userId);
      const fromApi = profileFromMember(member);
      const known = fromApi || findKnownUser(id);
      if (known && userDisplayName(known) && userDisplayName(known) !== id) {
        next[id] = known;
      } else if (known) {
        next[id] = known;
        if (userDisplayName(known) === id) {
          missing.push(id);
        }
      } else {
        missing.push(id);
      }
    });

    setMemberProfiles((prev) => ({ ...prev, ...next }));

    if (missing.length === 0) {
      return Promise.resolve();
    }

    const missingSet = new Set(missing.map(String));

    const applyFetched = (results) => {
      const fetched = {};
      results.forEach(({ id, user }) => {
        if (user && userDisplayName(user) && userDisplayName(user) !== String(id)) {
          fetched[id] = user;
          missingSet.delete(String(id));
        } else if (user) {
          fetched[id] = user;
        }
      });
      if (Object.keys(fetched).length > 0) {
        setMemberProfiles((prev) => ({ ...prev, ...fetched }));
      }
    };

    return Promise.all(
      missing.map((id) =>
        getUserById(id)
          .then((user) => ({ id, user }))
          .catch(() => ({ id, user: null }))
      )
    )
      .then(applyFetched)
      .then(() => {
        if (missingSet.size === 0 || !groupId || !currentUser || !currentUser.id) {
          return null;
        }
        // Fallback: names from group message history.
        return findGroupMessages(groupId, String(currentUser.id))
          .then((messages) => {
            const fetched = {};
            (Array.isArray(messages) ? messages : []).forEach((msg) => {
              const id = msg && msg.senderId != null ? String(msg.senderId) : "";
              if (!id || !missingSet.has(id)) return;
              if (!msg.senderName && !msg.senderLogin) return;
              fetched[id] = normalizeAuthUser(
                {
                  id,
                  name: msg.senderName,
                  login: msg.senderLogin,
                  username: msg.senderLogin,
                },
                id
              );
              missingSet.delete(id);
            });
            if (Object.keys(fetched).length > 0) {
              setMemberProfiles((prev) => ({ ...prev, ...fetched }));
            }
          })
          .catch(() => null);
      })
      .then(() => {
        if (missingSet.size === 0) {
          return null;
        }
        // Fallback: auth users list (when get-by-id is forbidden).
        return listAuthUsers(1, 100)
          .then((list) => {
            const byId = {};
            (list || []).forEach((user) => {
              if (user && user.id != null) {
                byId[String(user.id)] = user;
              }
            });
            const fetched = {};
            missingSet.forEach((id) => {
              if (byId[id]) {
                fetched[id] = byId[id];
              }
            });
            if (Object.keys(fetched).length > 0) {
              setMemberProfiles((prev) => ({ ...prev, ...fetched }));
            }
          })
          .catch(() => null);
      });
  };

  const load = () => {
    if (!groupId || !currentUser || !currentUser.id) {
      return Promise.resolve(null);
    }
    setLoading(true);
    return getGroup(groupId, currentUser.id)
      .then((groupDetails) => {
        setDetails(groupDetails);
        return resolveMemberProfiles(groupDetails && groupDetails.members).then(
          () => groupDetails
        );
      })
      .catch(() => {
        message.error("Не удалось загрузить группу");
        return null;
      })
      .finally(() => setLoading(false));
  };

  const notifyUpdated = (groupDetails) => {
    if (typeof onUpdated !== "function") return;
    const count =
      groupDetails && Array.isArray(groupDetails.members)
        ? groupDetails.members.length
        : undefined;
    onUpdated(
      count != null ? { groupId, memberCount: count } : { groupId }
    );
  };

  useEffect(() => {
    if (visible) {
      load();
    } else {
      setUsers([]);
      setSelectedUser(undefined);
      setDetails(null);
      setMemberProfiles({});
    }
  }, [visible, groupId]);

  const memberTitle = (member) => {
    const userId = member && member.userId;
    const user =
      profileFromMember(member) ||
      memberProfiles[String(userId)] ||
      findKnownUser(userId) ||
      { id: userId };
    const name = userDisplayName(user) || String(userId);
    const login = userLoginLabel(user);
    return login ? name + " (@" + login + ")" : name;
  };

  const handleAdd = () => {
    if (!selectedUser) return;
    const profile =
      users.find((item) => String(item.id) === String(selectedUser)) ||
      null;
    addGroupMember(
      groupId,
      String(selectedUser),
      String(currentUser.id),
      profile
    )
      .then(() => {
        message.success("Участник добавлен");
        setSelectedUser(undefined);
        return load();
      })
      .then((groupDetails) => notifyUpdated(groupDetails))
      .catch((error) =>
        message.error(
          (error && error.message) || "Не удалось добавить участника"
        )
      );
  };

  const handlePromote = (userId) => {
    promoteGroupMember(groupId, String(userId), String(currentUser.id))
      .then(() => {
        message.success("Права администратора выданы");
        return load();
      })
      .then((groupDetails) => notifyUpdated(groupDetails))
      .catch((error) =>
        message.error(
          (error && error.message) || "Не удалось назначить администратора"
        )
      );
  };

  const handleRemove = (userId) => {
    removeGroupMember(groupId, String(userId), String(currentUser.id))
      .then(() => {
        message.success("Участник удалён");
        return load();
      })
      .then((groupDetails) => notifyUpdated(groupDetails))
      .catch((error) =>
        message.error(
          (error && error.message) || "Не удалось удалить участника"
        )
      );
  };

  const roleLabel = (role) => {
    switch (role) {
      case "OWNER":
        return "Владелец";
      case "ADMIN":
        return "Админ";
      case "MEMBER":
        return "Участник";
      default:
        return role;
    }
  };

  const addOptions = users
    .filter((user) => {
      const members = (details && details.members) || [];
      return !members.some(
        (member) => String(member.userId) === String(user.id)
      );
    })
    .map((user) => ({
      label:
        (user.name || user.login || user.username) +
        " (@" +
        (user.login || user.username) +
        ")",
      value: user.id,
    }));

  return (
    <Modal
      title={details ? details.name + " — участники" : "Участники группы"}
      visible={visible}
      onCancel={onClose}
      footer={null}
      width={520}
    >
      {details && isOpenGroup && inviteUrl && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ marginBottom: 6, fontWeight: 600 }}>
            Ссылка-приглашение
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Input
              readOnly
              value={inviteUrl}
              onFocus={(e) => e.target.select()}
            />
            <Button type="primary" onClick={copyInviteLink}>
              Копировать
            </Button>
          </div>
        </div>
      )}
      {details && isOpenGroup && !inviteUrl && (
        <p style={{ marginBottom: 12, color: "#b45309" }}>
          Не удалось получить ссылку приглашения. Обновите страницу или
          пересоздайте группу как открытую.
        </p>
      )}
      {details && !isOpenGroup && (
        <p style={{ marginBottom: 12, color: "rgba(0,0,0,0.55)" }}>
          Это закрытая группа — ссылки-приглашения нет. Участников добавляет
          администратор вручную.
        </p>
      )}
      {isAdmin && details && !isOpenGroup && (
        <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <Select
            showSearch
            allowClear
            filterOption={false}
            placeholder="Введите логин для поиска"
            style={{ flex: 1 }}
            options={addOptions}
            value={selectedUser}
            onChange={setSelectedUser}
            onSearch={onSearch}
            notFoundContent={
              searching ? "Поиск..." : "Начните вводить логин"
            }
          />
          <Button type="primary" onClick={handleAdd}>
            Добавить
          </Button>
        </div>
      )}
      <List
        loading={loading}
        dataSource={(details && details.members) || []}
        renderItem={(member) => (
          <List.Item
            actions={
              isAdmin && member.role !== "OWNER"
                ? [
                    member.role !== "ADMIN" && (
                      <Button
                        key="promote"
                        size="small"
                        onClick={() => handlePromote(member.userId)}
                      >
                        Сделать админом
                      </Button>
                    ),
                    member.userId !== currentUser.id && (
                      <Button
                        key="remove"
                        size="small"
                        danger
                        onClick={() => handleRemove(member.userId)}
                      >
                        Удалить
                      </Button>
                    ),
                  ].filter(Boolean)
                : []
            }
          >
            <List.Item.Meta
              title={memberTitle(member)}
              description={<Tag>{roleLabel(member.role)}</Tag>}
            />
          </List.Item>
        )}
      />
    </Modal>
  );
}
