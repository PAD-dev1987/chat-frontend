import React, { useEffect, useRef, useState } from "react";
import { message as antdMessage, Button, Input, Modal } from "antd";
import {
  sortUsers,
  findUsers,
  getConversations,
  countNewMessages,
  findChatMessages,
  findChatMessage,
  getCurrentUser,
  clearAuthTokens,
  hasAuthSession,
  uploadChatFile,
  uploadGroupFile,
  getChatFileUrl,
  getGroups,
  joinGroup,
  findGroupMessages,
  toggleMessageReaction,
  editMessage,
  deleteMessage,
  CHAT_SERVICE,
  CHAT_WS_URL,
  resolveUserLogin,
  userDisplayName,
  userLoginLabel,
} from "../util/ApiUtil";
import { useRecoilValue, useRecoilState, useSetRecoilState } from "recoil";
import {
  loggedInUser,
  chatActiveContact,
  chatActiveGroup,
  chatViewMode,
  chatMessages,
} from "../atom/globalState";
import { CreateGroupModal, GroupMembersModal } from "./GroupModals";
import { MessageCommentsModal } from "./MessageCommentsModal";
import { UserAvatar } from "../components/UserAvatar";
import "./Chat.css";

var stompClient = null;
var groupSubscription = null;
var groupTypingSubscription = null;
var groupReadSubscription = null;
var groupCommentsSubscription = null;
var commentSubscription = null;
var commentReadSubscription = null;
var directTypingSubscription = null;
var groupReactionSubscription = null;
var directReactionSubscription = null;
var groupMessageEditSubscription = null;
var directMessageEditSubscription = null;

const TYPING_IDLE_MS = 2000;
const TYPING_SEND_INTERVAL_MS = 2000;
const TYPING_DISPLAY_DELAY_MS = 600;
const TYPING_HIDE_MS = 5000;
const QUICK_REACTIONS = [
  "👍", "👎", "❤️", "🔥", "😂", "🤣", "😮", "😢",
  "😡", "😍", "🤔", "👀", "🎉", "👏", "🙏", "💯",
  "✅", "❌", "⭐", "💔", "🚀", "💪", "😎", "🥳",
];

const formatTypingLabel = (names) => {
  if (!names || names.length === 0) return "";
  if (names.length === 1) return names[0] + " печатает...";
  if (names.length === 2) return names[0] + " и " + names[1] + " печатают...";
  return names[0] + ", " + names[1] + " и другие печатают...";
};

const formatReadersLabel = (item, resolveName) => {
  const total = item.totalReaders || 0;
  const readers = item.readers || [];
  const count = item.readCount != null ? item.readCount : readers.length;
  if (total === 0) return "";
  if (count === 0) return "Никто не прочитал";

  const names = readers.map(
    (reader) => resolveName(reader.userId) || reader.userId
  );
  if (count === total) {
    return "Прочитали: " + names.join(", ");
  }
  if (names.length <= 2) {
    return (
      "Прочитали: " + names.join(", ") + " (" + count + "/" + total + ")"
    );
  }
  return (
    "Прочитали: " +
    names.slice(0, 2).join(", ") +
    " и другие (" +
    count +
    "/" +
    total +
    ")"
  );
};

const formatEditedAt = (editedAt) => {
  if (!editedAt) return "";
  return new Date(editedAt).toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const isStompReady = () =>
  stompClient && stompClient.connected === true;

const normalizeMessage = (msg) => {
  if (!msg) return msg;
  const next = { ...msg };
  if (next.id != null && next.id !== "") {
    next.id = String(next.id);
  }
  if (next.senderId != null && next.senderId !== "") {
    next.senderId = String(next.senderId);
  }
  if (next.recipientId != null && next.recipientId !== "") {
    next.recipientId = String(next.recipientId);
  }
  if (next.groupId != null && next.groupId !== "") {
    next.groupId = String(next.groupId);
  }
  if (next.fileId) {
    next.fileId = String(next.fileId);
    if (!next.type) next.type = "FILE";
    if (!next.fileName && next.content) next.fileName = next.content;
    if (!next.content && next.fileName) next.content = next.fileName;
  }
  if (next.replyToMessageId != null && next.replyToMessageId !== "") {
    next.replyToMessageId = String(next.replyToMessageId);
  }
  if (next.replyToSenderId != null && next.replyToSenderId !== "") {
    next.replyToSenderId = String(next.replyToSenderId);
  }
  return next;
};

const sortMessagesByTime = (messages) =>
  [...(messages || [])].sort((a, b) => {
    const ta = new Date(a && a.timestamp ? a.timestamp : 0).getTime();
    const tb = new Date(b && b.timestamp ? b.timestamp : 0).getTime();
    return ta - tb;
  });

const isFileLikeMessage = (msg) => {
  const normalized = normalizeMessage(msg);
  if (!normalized || normalized.deleted) return false;
  return (
    normalized.type === "FILE" || !!normalized.fileId || !!normalized.fileName
  );
};

const mergeChatMessages = (base, patch) => {
  if (!base) return normalizeMessage(patch);
  if (!patch) return normalizeMessage(base);

  // Deleted tombstone always wins — session cache must not restore content/files.
  if (base.deleted || patch.deleted) {
    const preferred = patch.deleted ? patch : base;
    const other = patch.deleted ? base : patch;
    return normalizeMessage({
      ...other,
      ...preferred,
      id: preferred.id || other.id,
      deleted: true,
      deletedAt: preferred.deletedAt || other.deletedAt || null,
      content: "",
      type: "TEXT",
      fileId: "",
      fileName: "",
      fileSize: 0,
      contentType: "",
      edited: false,
      editedAt: null,
      reactions: [],
      commentCount: 0,
    });
  }

  const merged = { ...base, ...patch };
  const baseCount =
    base.commentCount != null && base.commentCount !== ""
      ? Number(base.commentCount)
      : 0;
  const patchCount =
    patch.commentCount != null && patch.commentCount !== ""
      ? Number(patch.commentCount)
      : 0;
  if (!Number.isNaN(baseCount) || !Number.isNaN(patchCount)) {
    merged.commentCount = Math.max(
      Number.isNaN(baseCount) ? 0 : baseCount,
      Number.isNaN(patchCount) ? 0 : patchCount
    );
  }
  const fileId = patch.fileId || base.fileId;
  if (fileId) {
    merged.fileId = String(fileId);
    merged.type = patch.type || base.type || "FILE";
    merged.fileName =
      patch.fileName || base.fileName || patch.content || base.content || "";
    merged.fileSize = patch.fileSize || base.fileSize || 0;
    merged.contentType = patch.contentType || base.contentType || "";
    if (!merged.content && merged.fileName) {
      merged.content = merged.fileName;
    }
  }
  if (!merged.replyToMessageId) {
    merged.replyToMessageId =
      patch.replyToMessageId || base.replyToMessageId || "";
  }
  if (!merged.replyToSenderId) {
    merged.replyToSenderId =
      patch.replyToSenderId || base.replyToSenderId || "";
  }
  if (!merged.replyToSenderName) {
    merged.replyToSenderName =
      patch.replyToSenderName || base.replyToSenderName || "";
  }
  if (!merged.replyToContent) {
    merged.replyToContent = patch.replyToContent || base.replyToContent || "";
  }
  if (base.replyToDeleted || patch.replyToDeleted) {
    merged.replyToDeleted = true;
    merged.replyToContent = "";
  }
  return normalizeMessage(merged);
};

const isSameGroupMessage = (a, b) => {
  if (!a || !b) return false;
  if (a.id && b.id && String(a.id) === String(b.id)) return true;
  if (String(a.senderId) !== String(b.senderId)) return false;
  if (String(a.groupId) !== String(b.groupId)) return false;

  const aIsFile = isFileLikeMessage(a);
  const bIsFile = isFileLikeMessage(b);
  if (aIsFile !== bIsFile) return false;

  if (aIsFile && bIsFile) {
    if (a.fileId && b.fileId) {
      return String(a.fileId) === String(b.fileId);
    }
    const aName = a.fileName || a.content || "";
    const bName = b.fileName || b.content || "";
    if (aName !== bName) return false;
    const aTime = new Date(a.timestamp).getTime();
    const bTime = new Date(b.timestamp).getTime();
    if (Number.isNaN(aTime) || Number.isNaN(bTime)) return false;
    return Math.abs(aTime - bTime) < 5000;
  }

  if ((a.content || "") !== (b.content || "")) return false;
  const aReply = a.replyToMessageId ? String(a.replyToMessageId) : "";
  const bReply = b.replyToMessageId ? String(b.replyToMessageId) : "";
  if (aReply !== bReply) return false;
  const aTime = new Date(a.timestamp).getTime();
  const bTime = new Date(b.timestamp).getTime();
  if (Number.isNaN(aTime) || Number.isNaN(bTime)) return true;
  return Math.abs(aTime - bTime) < 15000;
};

/** Optimistic direct message ↔ server echo without relying on id. */
const isSameDirectMessage = (a, b) => {
  if (!a || !b) return false;
  if (a.groupId || b.groupId) return false;
  if (a.id && b.id && String(a.id) === String(b.id)) return true;
  if (String(a.senderId) !== String(b.senderId)) return false;

  const aPeer = String(a.recipientId || "");
  const bPeer = String(b.recipientId || "");
  if (aPeer && bPeer && aPeer !== bPeer) return false;

  const aIsFile = isFileLikeMessage(a);
  const bIsFile = isFileLikeMessage(b);
  if (aIsFile !== bIsFile) return false;

  if (aIsFile && bIsFile) {
    if (a.fileId && b.fileId) {
      return String(a.fileId) === String(b.fileId);
    }
    const aName = a.fileName || a.content || "";
    const bName = b.fileName || b.content || "";
    if (aName !== bName) return false;
  } else if ((a.content || "") !== (b.content || "")) {
    return false;
  }

  const aReply = a.replyToMessageId ? String(a.replyToMessageId) : "";
  const bReply = b.replyToMessageId ? String(b.replyToMessageId) : "";
  if (aReply !== bReply) return false;

  const aTime = new Date(a.timestamp).getTime();
  const bTime = new Date(b.timestamp).getTime();
  if (Number.isNaN(aTime) || Number.isNaN(bTime)) return true;
  return Math.abs(aTime - bTime) < 15000;
};

const isSameMessage = (a, b) => {
  if (!a || !b) return false;
  if (a.id && b.id && String(a.id) === String(b.id)) return true;
  if (a.groupId || b.groupId) {
    return isSameGroupMessage(a, b);
  }
  return isSameDirectMessage(a, b);
};

const mergeMessageLists = (...lists) => {
  const result = [];
  const all = lists.reduce((acc, list) => acc.concat(list || []), []);
  all.forEach((msg) => {
    const normalized = normalizeMessage(msg);
    if (!normalized) return;
    const index = result.findIndex((existing) =>
      isSameMessage(existing, normalized)
    );
    if (index >= 0) {
      result[index] = mergeChatMessages(result[index], normalized);
    } else {
      result.push(normalized);
    }
  });
  return sortMessagesByTime(result);
};

const canEditMessage = (msg, currentUser) => {
  if (!msg || !msg.id || !currentUser || !currentUser.id) return false;
  if (msg.deleted) return false;
  if (String(msg.senderId) !== String(currentUser.id)) return false;
  return !(msg.type === "FILE" || (msg.fileId && msg.fileName));
};

const canDeleteMessage = (msg, currentUser) => {
  if (!msg || !msg.id || !currentUser || !currentUser.id) return false;
  if (msg.deleted) return false;
  return String(msg.senderId) === String(currentUser.id);
};

const notificationToMessage = (notification) => {
  const fileId = notification.fileId
    ? String(notification.fileId)
    : "";
  const type =
    notification.type || (fileId ? "FILE" : undefined);
  const fileName =
    notification.fileName ||
    (type === "FILE" ? notification.content : "") ||
    "";
  return normalizeMessage({
    id: notification.id,
    chatId: notification.chatId,
    groupId: notification.groupId,
    groupName: notification.groupName,
    senderId: notification.senderId,
    senderName: notification.senderName,
    recipientId: notification.recipientId,
    type,
    content: notification.content || fileName,
    fileId,
    fileName,
    fileSize: notification.fileSize,
    contentType: notification.contentType,
    timestamp: notification.timestamp || new Date().toISOString(),
    replyToMessageId: notification.replyToMessageId,
    replyToSenderId: notification.replyToSenderId,
    replyToSenderName: notification.replyToSenderName,
    replyToContent: notification.replyToContent,
    replyToDeleted: notification.replyToDeleted,
  });
};

const Chat = (props) => {
  const currentUser = useRecoilValue(loggedInUser);
  const setLoggedInUser = useSetRecoilState(loggedInUser);
  const [text, setText] = useState("");
  const [contacts, setContacts] = useState([]);
  const [groups, setGroups] = useState([]);
  const [allUsers, setAllUsers] = useState([]);
  const [userSearch, setUserSearch] = useState("");
  const [userSearchLoading, setUserSearchLoading] = useState(false);
  const userSearchRef = useRef("");
  const userSearchTimerRef = useRef(null);
  const [activeContact, setActiveContact] = useRecoilState(chatActiveContact);
  const [activeGroup, setActiveGroup] = useRecoilState(chatActiveGroup);
  const [viewMode, setViewMode] = useRecoilState(chatViewMode);
  const [messages, setMessages] = useRecoilState(chatMessages);
  const [uploading, setUploading] = useState(false);
  const [createGroupVisible, setCreateGroupVisible] = useState(false);
  const [membersModalVisible, setMembersModalVisible] = useState(false);
  const [commentsModalVisible, setCommentsModalVisible] = useState(false);
  const [commentsMessage, setCommentsMessage] = useState(null);
  const [incomingComment, setIncomingComment] = useState(null);
  const [incomingCommentRead, setIncomingCommentRead] = useState(null);
  const [reactionPickerId, setReactionPickerId] = useState(null);
  const [editingMessageId, setEditingMessageId] = useState(null);
  const [editDraft, setEditDraft] = useState("");
  const [replyToMessage, setReplyToMessage] = useState(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [directTyper, setDirectTyper] = useState(null);
  const [groupTypers, setGroupTypers] = useState({});
  const commentsModalVisibleRef = useRef(false);
  const commentsMessageRef = useRef(null);
  const applyMessageEditRef = useRef(null);
  const fileInputRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const messagesEndRef = useRef(null);
  const directMessagesCacheRef = useRef({});
  const activeContactRef = useRef(null);
  const activeGroupRef = useRef(null);
  const viewModeRef = useRef(viewMode);
  const currentUserRef = useRef(currentUser);
  const typingTimeoutsRef = useRef({});
  const directChatIdRef = useRef(null);
  const pendingReactionsRef = useRef({});
  const groupRefreshTimerRef = useRef(null);
  const typingIdleRef = useRef(null);
  const typingDisplayRef = useRef({});
  const lastTypingSentRef = useRef(0);
  const isTypingRef = useRef(false);
  const onDirectTypingMessageRef = useRef(null);
  const onGroupCommentEventRef = useRef(null);
  // Peers/groups whose unread was cleared locally; keep badge at 0 until
  // server confirms 0 or a new message arrives while the chat is not open.
  const clearedUnreadPeersRef = useRef(new Set());
  const clearedUnreadGroupsRef = useRef(new Set());
  const conversationsLoadSeqRef = useRef(0);
  const groupsLoadSeqRef = useRef(0);

  // Keep refs in sync after commit. Eager updates in selectContact/selectGroup
  // still win during the same tick — do NOT assign from state during render
  // (that overwrites eager refs when an unrelated setState re-renders first).
  useEffect(() => {
    activeContactRef.current = activeContact;
  }, [activeContact]);
  useEffect(() => {
    activeGroupRef.current = activeGroup;
  }, [activeGroup]);
  useEffect(() => {
    viewModeRef.current = viewMode;
  }, [viewMode]);
  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);
  commentsModalVisibleRef.current = commentsModalVisible;
  commentsMessageRef.current = commentsMessage;

  const isGroupMode = viewMode === "groups";
  const canChat = isGroupMode ? !!activeGroup : !!activeContact;

  useEffect(() => {
    setDirectTyper(null);
    setGroupTypers({});
    isTypingRef.current = false;
    lastTypingSentRef.current = 0;
    if (typingIdleRef.current) {
      window.clearTimeout(typingIdleRef.current);
      typingIdleRef.current = null;
    }
    Object.values(typingDisplayRef.current).forEach((timeoutId) => {
      window.clearTimeout(timeoutId);
    });
    typingDisplayRef.current = {};
    Object.values(typingTimeoutsRef.current).forEach((timeoutId) => {
      window.clearTimeout(timeoutId);
    });
    typingTimeoutsRef.current = {};
  }, [activeContact, activeGroup, isGroupMode]);

  useEffect(() => {
    if (!hasAuthSession()) {
      const params = new URLSearchParams(props.location.search);
      const inviteToken = params.get("join");
      if (inviteToken) {
        try {
          sessionStorage.setItem("pendingGroupInvite", inviteToken);
        } catch (e) {
          /* ignore */
        }
      }
      props.history.push("/login");
      return;
    }
    if (!currentUser || !currentUser.id) {
      getCurrentUser()
        .then((user) => {
          const login = resolveUserLogin(user);
          setLoggedInUser({
            ...user,
            login: login || user.login,
            username: user.username || login || user.login,
            name: userDisplayName({ ...user, login }),
          });
        })
        .catch(() => {
          clearAuthTokens();
          props.history.push("/login");
        });
    }
  }, []);

  useEffect(() => {
    if (!currentUser || !currentUser.id) return;
    connect();
    setContacts([]);
    setAllUsers([]);
    setUserSearch("");
    userSearchRef.current = "";
    loadGroups();

    const params = new URLSearchParams(props.location.search);
    let inviteToken = params.get("join");
    if (!inviteToken) {
      try {
        inviteToken = sessionStorage.getItem("pendingGroupInvite");
      } catch (e) {
        inviteToken = null;
      }
    }
    if (inviteToken) {
      try {
        sessionStorage.removeItem("pendingGroupInvite");
      } catch (e) {
        /* ignore */
      }
      joinGroup(inviteToken, String(currentUser.id))
        .then((group) => {
          selectGroup({
            id: String(group.id),
            name: group.name,
            myRole: group.myRole,
            type: group.type,
            memberCount: group.memberCount,
          });
          antdMessage.success("Вы вступили в группу " + group.name);
          props.history.replace("/");
        })
        .catch((error) => {
          antdMessage.error(
            (error && error.message) || "Не удалось вступить в группу"
          );
          props.history.replace("/");
        });
    } else {
      setActiveContact(null);
      setActiveGroup(null);
      setMessages([]);
    }

    return () => {
      unsubscribeGroupTopic();
      unsubscribeGroupTypingTopic();
      unsubscribeGroupReadTopic();
      unsubscribeGroupCommentsTopic();
      unsubscribeDirectTypingTopic();
      unsubscribeCommentTopic();
      unsubscribeCommentReadTopic();
      unsubscribeGroupReactionTopic();
      unsubscribeDirectReactionTopic();
      unsubscribeGroupMessageEditTopic();
      unsubscribeDirectMessageEditTopic();
      if (groupRefreshTimerRef.current) {
        window.clearTimeout(groupRefreshTimerRef.current);
        groupRefreshTimerRef.current = null;
      }
      if (userSearchTimerRef.current) {
        window.clearTimeout(userSearchTimerRef.current);
        userSearchTimerRef.current = null;
      }
      if (typingIdleRef.current) {
        window.clearTimeout(typingIdleRef.current);
        typingIdleRef.current = null;
      }
      setWsConnected(false);
      if (stompClient) {
        try {
          stompClient.disconnect(() => {});
        } catch (e) {
          /* ignore */
        }
        stompClient = null;
      }
    };
  }, [currentUser && currentUser.id]);

  const clearUnreadForContact = (peerId) => {
    const id = String(peerId || "");
    if (!id) return;
    clearedUnreadPeersRef.current.add(id);
    setContacts((prev) =>
      (prev || []).map((contact) =>
        String(contact.id) === id
          ? { ...contact, newMessages: 0 }
          : contact
      )
    );
  };

  const clearUnreadForGroup = (groupId) => {
    const id = String(groupId || "");
    if (!id) return;
    clearedUnreadGroupsRef.current.add(id);
    setGroups((prev) =>
      (prev || []).map((group) =>
        String(group.id) === id ? { ...group, unreadCount: 0 } : group
      )
    );
    setActiveGroup((prev) =>
      prev && String(prev.id) === id ? { ...prev, unreadCount: 0 } : prev
    );
  };

  const cacheDirectMessages = (peerId, messages) => {
    const key = String(peerId || "");
    const user = currentUserRef.current;
    if (!key || !user || !user.id) return;
    const prev = directMessagesCacheRef.current[key] || [];
    const merged = mergeMessageLists(prev, messages || []);
    directMessagesCacheRef.current[key] = merged;
    try {
      sessionStorage.setItem(
        "dm:" + String(user.id) + ":" + key,
        JSON.stringify(merged)
      );
    } catch (e) {
      /* ignore quota */
    }
  };

  const replaceDirectMessagesCache = (peerId, messages) => {
    const key = String(peerId || "");
    const user = currentUserRef.current;
    if (!key || !user || !user.id) return;
    const merged = mergeMessageLists(messages || []);
    directMessagesCacheRef.current[key] = merged;
    try {
      sessionStorage.setItem(
        "dm:" + String(user.id) + ":" + key,
        JSON.stringify(merged)
      );
    } catch (e) {
      /* ignore quota */
    }
  };

  const getCachedDirectMessages = (peerId) => {
    const key = String(peerId || "");
    const user = currentUserRef.current;
    if (!key) return [];
    const mem = directMessagesCacheRef.current[key];
    if (mem && mem.length) {
      const deduped = mergeMessageLists(mem);
      if (deduped.length !== mem.length) {
        replaceDirectMessagesCache(key, deduped);
      }
      return deduped;
    }
    if (!user || !user.id) return [];
    try {
      const raw = sessionStorage.getItem("dm:" + String(user.id) + ":" + key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length) {
        const deduped = mergeMessageLists(parsed);
        directMessagesCacheRef.current[key] = deduped;
        if (deduped.length !== parsed.length) {
          replaceDirectMessagesCache(key, deduped);
        }
        return deduped;
      }
    } catch (e) {
      /* ignore */
    }
    return [];
  };

  useEffect(() => {
    if (!activeContact || !currentUser || !currentUser.id || isGroupMode) return;
    const peerId = String(activeContact.id);
    const cached = getCachedDirectMessages(peerId);
    if (cached.length) {
      setMessages(cached);
    }

    let cancelled = false;
    findChatMessages(peerId, String(currentUser.id))
      .then((msgs) => {
        // Server marks READ even if we navigated away; keep sidebar in sync.
        clearUnreadForContact(peerId);
        if (cancelled) {
          loadConversations();
          return;
        }
        const serverList = (Array.isArray(msgs) ? msgs : []).map(
          normalizeMessage
        );
        if (!serverList.length && cached.length) {
          setMessages(cached);
          loadConversations();
          return;
        }
        // Cache first, server last so persisted deletes win over stale session cache.
        const merged = mergeMessageLists(cached, serverList);
        replaceDirectMessagesCache(peerId, merged);
        setMessages(merged);
        const chatId = merged.find((m) => m.chatId)?.chatId;
        if (chatId) {
          directChatIdRef.current = chatId;
        }
        // Refresh sidebar counts after server marked messages as READ.
        loadConversations();
      })
      .catch((error) => {
        if (!cancelled) {
          console.log("findChatMessages failed", error);
          if (cached.length) {
            setMessages(cached);
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeContact && activeContact.id, isGroupMode, currentUser && currentUser.id]);

  useEffect(() => {
    if (!messagesEndRef.current) return;
    messagesEndRef.current.scrollIntoView({ behavior: "auto", block: "end" });
  }, [messages, activeContact && activeContact.id, activeGroup && activeGroup.id]);

  const loadGroupMessagesForGroup = (groupId) => {
    const user = currentUserRef.current;
    if (!groupId || !user || !user.id) return;
    const requestedId = String(groupId);
    findGroupMessages(requestedId, String(user.id))
      .then((msgs) => {
        clearUnreadForGroup(requestedId);
        const stillActive =
          viewModeRef.current === "groups" &&
          activeGroupRef.current &&
          String(activeGroupRef.current.id) === requestedId;
        if (stillActive) {
          setMessages((msgs || []).map(normalizeMessage));
        }
        loadGroups();
      })
      .catch((error) => console.log(error));
  };

  useEffect(() => {
    if (!activeGroup || !currentUser || !currentUser.id || !isGroupMode) return;
    clearUnreadForGroup(activeGroup.id);
    loadGroupMessagesForGroup(activeGroup.id);
  }, [activeGroup && activeGroup.id, isGroupMode, currentUser && currentUser.id]);

  useEffect(() => {
    if (!wsConnected || !isGroupMode || !activeGroup) {
      unsubscribeGroupTopic();
      return undefined;
    }
    subscribeGroupTopic(String(activeGroup.id));
    return () => unsubscribeGroupTopic();
  }, [activeGroup, isGroupMode, wsConnected]);

  useEffect(() => {
    if (!wsConnected || !isGroupMode || !activeGroup) {
      unsubscribeGroupCommentsTopic();
      return undefined;
    }
    subscribeGroupCommentsTopic(String(activeGroup.id));
    return () => unsubscribeGroupCommentsTopic();
  }, [activeGroup, isGroupMode, wsConnected]);

  useEffect(() => {
    if (!wsConnected || !isGroupMode || !activeGroup) {
      unsubscribeGroupTypingTopic();
      return undefined;
    }
    subscribeGroupTypingTopic(String(activeGroup.id));
    return () => unsubscribeGroupTypingTopic();
  }, [activeGroup, isGroupMode, wsConnected]);

  useEffect(() => {
    if (!wsConnected || !isGroupMode || !activeGroup) {
      unsubscribeGroupReadTopic();
      return undefined;
    }
    subscribeGroupReadTopic(String(activeGroup.id));
    return () => unsubscribeGroupReadTopic();
  }, [activeGroup, isGroupMode, wsConnected]);

  useEffect(() => {
    if (!wsConnected || !currentUser || !currentUser.id || isGroupMode) {
      unsubscribeDirectTypingTopic();
      return undefined;
    }
    subscribeDirectTypingTopic();
    return () => unsubscribeDirectTypingTopic();
  }, [wsConnected, currentUser && currentUser.id, isGroupMode]);

  useEffect(() => {
    if (
      !wsConnected ||
      !commentsModalVisible ||
      !commentsMessage ||
      !commentsMessage.id ||
      !activeGroup ||
      !activeGroup.id
    ) {
      unsubscribeCommentReadTopic();
      return undefined;
    }
    subscribeCommentReadTopic(
      String(activeGroup.id),
      String(commentsMessage.id)
    );
    return () => unsubscribeCommentReadTopic();
  }, [
    wsConnected,
    commentsModalVisible,
    commentsMessage && commentsMessage.id,
    activeGroup && activeGroup.id,
  ]);

  useEffect(() => {
    if (
      !wsConnected ||
      !commentsModalVisible ||
      !commentsMessage ||
      !commentsMessage.id ||
      !activeGroup ||
      !activeGroup.id
    ) {
      unsubscribeCommentTopic();
      return undefined;
    }
    subscribeCommentTopic(
      String(activeGroup.id),
      String(commentsMessage.id),
      (comment) => {
        if (onGroupCommentEventRef.current) {
          onGroupCommentEventRef.current(comment);
        }
      }
    );
    return () => unsubscribeCommentTopic();
  }, [
    wsConnected,
    commentsModalVisible,
    commentsMessage && commentsMessage.id,
    activeGroup && activeGroup.id,
  ]);

  const directChatId =
    messages.find((m) => m.chatId)?.chatId || directChatIdRef.current;

  useEffect(() => {
    if (!wsConnected || !isGroupMode || !activeGroup) {
      unsubscribeGroupReactionTopic();
      return undefined;
    }
    subscribeGroupReactionTopic(String(activeGroup.id));
    return () => unsubscribeGroupReactionTopic();
  }, [wsConnected, isGroupMode, activeGroup]);

  useEffect(() => {
    if (!wsConnected || isGroupMode || !activeContact || !directChatId) {
      unsubscribeDirectReactionTopic();
      return undefined;
    }
    subscribeDirectReactionTopic(directChatId);
    return () => unsubscribeDirectReactionTopic();
  }, [wsConnected, isGroupMode, activeContact, directChatId]);

  useEffect(() => {
    if (!wsConnected || !isGroupMode || !activeGroup) {
      unsubscribeGroupMessageEditTopic();
      return undefined;
    }
    subscribeGroupMessageEditTopic(String(activeGroup.id));
    return () => unsubscribeGroupMessageEditTopic();
  }, [wsConnected, isGroupMode, activeGroup]);

  useEffect(() => {
    if (!wsConnected || isGroupMode || !activeContact || !directChatId) {
      unsubscribeDirectMessageEditTopic();
      return undefined;
    }
    subscribeDirectMessageEditTopic(directChatId);
    return () => unsubscribeDirectMessageEditTopic();
  }, [wsConnected, isGroupMode, activeContact, directChatId]);

  const connect = () => {
    if (!currentUser || !currentUser.id) return;
    if (stompClient && stompClient.connected) return;
    if (stompClient) {
      try {
        stompClient.disconnect(() => {});
      } catch (e) {
        /* ignore */
      }
      stompClient = null;
    }

    const Stomp = require("stompjs");
    const SockJS = require("sockjs-client");
    const socket = new SockJS(CHAT_WS_URL);
    stompClient = Stomp.over(socket);
    stompClient.debug = null;
    stompClient.connect(
      {
        userId: String(currentUser.id),
        username: currentUser.login || currentUser.username || "",
        name: currentUser.name || "",
        profilePicture: currentUser.profilePicture || "",
      },
      onConnected,
      onError
    );
  };

  const subscribeGroupTopic = (groupId) => {
    if (!isStompReady() || !groupId) return;
    unsubscribeGroupTopic();
    groupSubscription = stompClient.subscribe(
      "/topic/group/" + groupId + "/messages",
      onGroupTopicMessage
    );
  };

  const onGroupCommentEvent = (comment) => {
    if (!comment || !comment.messageId) return;

    const messageId = String(comment.messageId);
    const applyCount = (count) => {
      setMessages((prev) => {
        let changed = false;
        const next = prev.map((item) => {
          if (String(item.id) !== messageId) return item;
          const current = Number(item.commentCount) || 0;
          if (current === count) return item;
          changed = true;
          return { ...item, commentCount: count };
        });
        return changed ? next : prev;
      });
    };

    if (comment.commentCount != null && comment.commentCount !== "") {
      const count = Number(comment.commentCount);
      if (!Number.isNaN(count)) {
        applyCount(count);
      }
    } else if (
      comment.id &&
      !String(comment.id).startsWith("pending-") &&
      !comment.edited
    ) {
      setMessages((prev) =>
        prev.map((item) => {
          if (String(item.id) !== messageId) return item;
          return {
            ...item,
            commentCount: (Number(item.commentCount) || 0) + 1,
          };
        })
      );
    }

    const modalOpen = commentsModalVisibleRef.current;
    const modalMessage = commentsMessageRef.current;
    if (
      modalOpen &&
      modalMessage &&
      String(modalMessage.id) === messageId
    ) {
      setIncomingComment({
        ...comment,
        _receivedAt: Date.now(),
      });
    }
  };
  onGroupCommentEventRef.current = onGroupCommentEvent;

  const subscribeGroupCommentsTopic = (groupId) => {
    if (!isStompReady() || !groupId) return;
    unsubscribeGroupCommentsTopic();
    groupCommentsSubscription = stompClient.subscribe(
      "/topic/group/" + String(groupId) + "/comments",
      (msg) => {
        try {
          if (onGroupCommentEventRef.current) {
            onGroupCommentEventRef.current(JSON.parse(msg.body));
          }
        } catch (e) {
          /* ignore malformed payload */
        }
      }
    );
  };

  const unsubscribeGroupCommentsTopic = () => {
    if (groupCommentsSubscription) {
      try {
        groupCommentsSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      groupCommentsSubscription = null;
    }
  };

  const subscribeCommentTopic = (groupId, messageId, callback) => {
    if (!isStompReady() || !groupId || !messageId) return;
    unsubscribeCommentTopic();
    commentSubscription = stompClient.subscribe(
      "/topic/group/" +
        String(groupId) +
        "/comments/" +
        String(messageId),
      (msg) => callback(JSON.parse(msg.body))
    );
  };

  const unsubscribeCommentTopic = () => {
    if (commentSubscription) {
      try {
        commentSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      commentSubscription = null;
    }
  };

  const unsubscribeGroupTopic = () => {
    if (groupSubscription) {
      try {
        groupSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      groupSubscription = null;
    }
  };

  const subscribeDirectTypingTopic = () => {
    if (!isStompReady() || !currentUser || !currentUser.id) return;
    unsubscribeDirectTypingTopic();
    directTypingSubscription = stompClient.subscribe(
      "/user/" + String(currentUser.id) + "/queue/typing",
      (msg) => {
        if (onDirectTypingMessageRef.current) {
          onDirectTypingMessageRef.current(msg);
        }
      }
    );
  };

  const unsubscribeDirectTypingTopic = () => {
    if (directTypingSubscription) {
      try {
        directTypingSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      directTypingSubscription = null;
    }
    setDirectTyper(null);
  };

  const subscribeGroupTypingTopic = (groupId) => {
    if (!isStompReady() || !groupId) return;
    unsubscribeGroupTypingTopic();
    groupTypingSubscription = stompClient.subscribe(
      "/topic/group/" + groupId + "/typing",
      onGroupTypingMessage
    );
  };

  const unsubscribeGroupTypingTopic = () => {
    if (groupTypingSubscription) {
      try {
        groupTypingSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      groupTypingSubscription = null;
    }
    setGroupTypers({});
  };

  const subscribeGroupReadTopic = (groupId) => {
    if (!isStompReady() || !groupId) return;
    unsubscribeGroupReadTopic();
    groupReadSubscription = stompClient.subscribe(
      "/topic/group/" + groupId + "/read-receipts",
      onGroupReadReceipt
    );
  };

  const unsubscribeGroupReadTopic = () => {
    if (groupReadSubscription) {
      try {
        groupReadSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      groupReadSubscription = null;
    }
  };

  const subscribeCommentReadTopic = (groupId, messageId) => {
    if (!isStompReady() || !groupId || !messageId) return;
    unsubscribeCommentReadTopic();
    commentReadSubscription = stompClient.subscribe(
      "/topic/group/" + groupId + "/comments/" + messageId + "/read",
      onCommentReadReceipt
    );
  };

  const unsubscribeCommentReadTopic = () => {
    if (commentReadSubscription) {
      try {
        commentReadSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      commentReadSubscription = null;
    }
  };

  const onReactionUpdate = (msg) => {
    const update = JSON.parse(msg.body);
    if (!update.messageId) return;
    applyReactionUpdate(String(update.messageId), update.reactions || []);
  };

  const subscribeGroupReactionTopic = (groupId) => {
    if (!isStompReady() || !groupId) return;
    unsubscribeGroupReactionTopic();
    groupReactionSubscription = stompClient.subscribe(
      "/topic/group/" + groupId + "/message-reactions",
      onReactionUpdate
    );
  };

  const unsubscribeGroupReactionTopic = () => {
    if (groupReactionSubscription) {
      try {
        groupReactionSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      groupReactionSubscription = null;
    }
  };

  const subscribeDirectReactionTopic = (chatId) => {
    if (!isStompReady() || !chatId) return;
    unsubscribeDirectReactionTopic();
    directReactionSubscription = stompClient.subscribe(
      "/topic/direct/" + chatId + "/message-reactions",
      onReactionUpdate
    );
  };

  const unsubscribeDirectReactionTopic = () => {
    if (directReactionSubscription) {
      try {
        directReactionSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      directReactionSubscription = null;
    }
  };

  const onMessageEditUpdate = (msg) => {
    try {
      const update = JSON.parse(msg.body);
      if (!update || !update.messageId) return;
      if (applyMessageEditRef.current) {
        applyMessageEditRef.current(update);
      }
    } catch (e) {
      /* ignore malformed payload */
    }
  };

  const subscribeGroupMessageEditTopic = (groupId) => {
    if (!isStompReady() || !groupId) return;
    unsubscribeGroupMessageEditTopic();
    groupMessageEditSubscription = stompClient.subscribe(
      "/topic/group/" + groupId + "/message-edits",
      onMessageEditUpdate
    );
  };

  const unsubscribeGroupMessageEditTopic = () => {
    if (groupMessageEditSubscription) {
      try {
        groupMessageEditSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      groupMessageEditSubscription = null;
    }
  };

  const subscribeDirectMessageEditTopic = (chatId) => {
    if (!isStompReady() || !chatId) return;
    unsubscribeDirectMessageEditTopic();
    directMessageEditSubscription = stompClient.subscribe(
      "/topic/direct/" + chatId + "/message-edits",
      onMessageEditUpdate
    );
  };

  const unsubscribeDirectMessageEditTopic = () => {
    if (directMessageEditSubscription) {
      try {
        directMessageEditSubscription.unsubscribe();
      } catch (e) {
        /* ignore */
      }
      directMessageEditSubscription = null;
    }
  };

  const applyGroupReadReceipt = (event) => {
    if (!event || !event.userId || !event.readAt) return;
    if (String(event.userId) === String(currentUser.id)) return;

    const readAt = new Date(event.readAt).getTime();
    setMessages((prev) =>
      prev.map((message) => {
        if (String(message.senderId) !== String(currentUser.id)) {
          return message;
        }
        const messageTime = new Date(message.timestamp).getTime();
        if (messageTime > readAt) {
          return message;
        }
        const readers = message.readers || [];
        if (readers.some((reader) => String(reader.userId) === String(event.userId))) {
          return message;
        }
        const nextReaders = [
          ...readers,
          { userId: event.userId, readAt: event.readAt },
        ];
        return {
          ...message,
          readers: nextReaders,
          readCount: nextReaders.length,
          totalReaders: message.totalReaders || nextReaders.length,
        };
      })
    );
  };

  const onGroupReadReceipt = (msg) => {
    applyGroupReadReceipt(JSON.parse(msg.body));
  };

  const onCommentReadReceipt = (msg) => {
    setIncomingCommentRead(JSON.parse(msg.body));
  };

  const scheduleTypingClear = (key, clearFn) => {
    if (typingTimeoutsRef.current[key]) {
      window.clearTimeout(typingTimeoutsRef.current[key]);
    }
    typingTimeoutsRef.current[key] = window.setTimeout(() => {
      clearFn();
      delete typingTimeoutsRef.current[key];
    }, TYPING_HIDE_MS);
  };

  const cancelTypingDisplay = (key) => {
    if (typingDisplayRef.current[key]) {
      window.clearTimeout(typingDisplayRef.current[key]);
      delete typingDisplayRef.current[key];
    }
  };

  const showTypingIndicator = (key, showFn) => {
    cancelTypingDisplay(key);
    typingDisplayRef.current[key] = window.setTimeout(() => {
      delete typingDisplayRef.current[key];
      showFn();
    }, TYPING_DISPLAY_DELAY_MS);
  };

  const hideTypingIndicator = (key, hideFn) => {
    cancelTypingDisplay(key);
    if (typingTimeoutsRef.current[key]) {
      window.clearTimeout(typingTimeoutsRef.current[key]);
      delete typingTimeoutsRef.current[key];
    }
    hideFn();
  };

  const onDirectTypingMessage = (msg) => {
    const event = JSON.parse(msg.body);
    const user = currentUserRef.current;
    if (!user || !user.id) return;
    if (String(event.senderId) === String(user.id)) return;

    if (viewModeRef.current !== "direct") {
      return;
    }

    const contact = activeContactRef.current;
    if (!contact || String(event.senderId) !== String(contact.id)) {
      return;
    }

    if (!event.typing) {
      hideTypingIndicator("direct", () => setDirectTyper(null));
      return;
    }

    showTypingIndicator("direct", () => {
      setDirectTyper({
        id: event.senderId,
        name: event.senderName || contact.name || "Пользователь",
      });
      scheduleTypingClear("direct", () => setDirectTyper(null));
    });
  };

  onDirectTypingMessageRef.current = onDirectTypingMessage;

  const onGroupTypingMessage = (msg) => {
    const event = JSON.parse(msg.body);
    if (String(event.senderId) === String(currentUser.id)) return;

    const group = activeGroupRef.current;
    if (!group || String(event.groupId) !== String(group.id)) {
      return;
    }

    const senderKey = String(event.senderId);
    if (!event.typing) {
      hideTypingIndicator(senderKey, () => {
        setGroupTypers((prev) => {
          if (!prev[senderKey]) return prev;
          const next = { ...prev };
          delete next[senderKey];
          return next;
        });
      });
      return;
    }

    const senderName = event.senderName || "Участник";
    showTypingIndicator(senderKey, () => {
      setGroupTypers((prev) => ({ ...prev, [senderKey]: senderName }));
      scheduleTypingClear(senderKey, () => {
        setGroupTypers((prev) => {
          if (!prev[senderKey]) return prev;
          const next = { ...prev };
          delete next[senderKey];
          return next;
        });
      });
    });
  };

  const sendTypingSignal = (typing) => {
    if (!isStompReady()) return;

    const user = currentUserRef.current;
    if (!user || !user.id) return;

    const now = Date.now();
    if (typing) {
      if (
        isTypingRef.current &&
        now - lastTypingSentRef.current < TYPING_SEND_INTERVAL_MS
      ) {
        return;
      }
      isTypingRef.current = true;
      lastTypingSentRef.current = now;
    } else {
      if (!isTypingRef.current) return;
      isTypingRef.current = false;
      lastTypingSentRef.current = 0;
    }

    const inGroupChat =
      viewModeRef.current === "groups" && activeGroupRef.current;
    if (inGroupChat) {
      const group = activeGroupRef.current;
      if (!group || !group.id) return;
      stompClient.send(
        "/app/group-typing",
        {},
        JSON.stringify({
          groupId: String(group.id),
          senderId: String(user.id),
          senderName: user.name,
          typing,
        })
      );
      return;
    }

    const contact = activeContactRef.current;
    if (!contact || !contact.id) return;
    stompClient.send(
      "/app/chat-typing",
      {},
      JSON.stringify({
        recipientId: String(contact.id),
        senderId: String(user.id),
        senderName: user.name,
        typing,
      })
    );
  };

  const scheduleTypingStop = () => {
    if (typingIdleRef.current) {
      window.clearTimeout(typingIdleRef.current);
    }
    typingIdleRef.current = window.setTimeout(() => {
      typingIdleRef.current = null;
      sendTypingSignal(false);
    }, TYPING_IDLE_MS);
  };

  const handleTextChange = (event) => {
    const value = event.target.value;
    setText(value);
    if (!canChat || uploading) return;

    if (!value.trim()) {
      if (typingIdleRef.current) {
        window.clearTimeout(typingIdleRef.current);
        typingIdleRef.current = null;
      }
      sendTypingSignal(false);
      return;
    }

    sendTypingSignal(true);
    scheduleTypingStop();
  };

  const stopTyping = () => {
    if (typingIdleRef.current) {
      window.clearTimeout(typingIdleRef.current);
      typingIdleRef.current = null;
    }
    sendTypingSignal(false);
    setDirectTyper(null);
  };

  const onConnected = () => {
    setWsConnected(true);
    stompClient.subscribe(
      "/user/" + String(currentUser.id) + "/queue/messages",
      onUserQueueMessage
    );
    stompClient.subscribe(
      "/user/" + String(currentUser.id) + "/queue/status",
      onStatusQueueMessage
    );
    stompClient.subscribe(
      "/user/" + String(currentUser.id) + "/queue/reactions",
      onReactionUpdate
    );
    stompClient.subscribe(
      "/user/" + String(currentUser.id) + "/queue/message-edits",
      onMessageEditUpdate
    );
    stompClient.subscribe(
      "/user/" + String(currentUser.id) + "/queue/comments",
      (msg) => {
        try {
          if (onGroupCommentEventRef.current) {
            onGroupCommentEventRef.current(JSON.parse(msg.body));
          }
        } catch (e) {
          /* ignore malformed payload */
        }
      }
    );
    stompClient.subscribe(
      "/user/" + String(currentUser.id) + "/queue/groups",
      () => {
        loadGroups();
      }
    );
    stompClient.subscribe("/topic/online", () => {
      loadContacts();
    });
    loadContacts();
    loadGroups();
  };

  const onError = (err) => {
    setWsConnected(false);
    console.log(err);
  };

  const sendGroupComment = (messageId, content) => {
    if (!isStompReady() || !activeGroup || !currentUser || !messageId) {
      return false;
    }
    stompClient.send(
      "/app/group-comment",
      {},
      JSON.stringify({
        groupId: String(activeGroup.id),
        messageId: String(messageId),
        senderId: String(currentUser.id),
        senderName: currentUser.name,
        content,
      })
    );
    return true;
  };

  const appendMessage = (chatMessage) => {
    const normalized = normalizeMessage(chatMessage);
    if (!normalized) return;
    setMessages((prev) => {
      if (normalized.id) {
        const index = prev.findIndex(
          (m) => String(m.id) === String(normalized.id)
        );
        if (index >= 0) {
          const next = [...prev];
          next[index] = mergeChatMessages(next[index], normalized);
          return next;
        }
      }
      if (normalized.groupId) {
        const dupIndex = prev.findIndex((m) =>
          isSameGroupMessage(m, normalized)
        );
        if (dupIndex >= 0) {
          const next = [...prev];
          next[dupIndex] = mergeChatMessages(next[dupIndex], normalized);
          return next;
        }
      } else {
        const dupIndex = prev.findIndex((m) =>
          isSameDirectMessage(m, normalized)
        );
        if (dupIndex >= 0) {
          const next = [...prev];
          next[dupIndex] = mergeChatMessages(next[dupIndex], normalized);
          return next;
        }
      }
      return [...prev, normalized];
    });
  };

  const handleIncomingNotification = (notification) => {
    if (!notification || !notification.id) return;
    const fallback = () =>
      appendMessage(notificationToMessage(notification));
    findChatMessage(notification.id)
      .then((message) => appendMessage(message))
      .catch(fallback);
  };

  const applyStatusUpdate = (messageId, status) => {
    const id = String(messageId || "");
    if (!id) return;
    const pendingReactions = pendingReactionsRef.current[id];
    setMessages((prev) => {
      const existingIndex = prev.findIndex((m) => String(m.id) === id);
      if (existingIndex >= 0) {
        return prev.map((m) => {
          if (String(m.id) !== id) return m;
          const next = { ...m, status };
          if (pendingReactions) {
            next.reactions = pendingReactions;
          }
          return next;
        });
      }
      for (let i = prev.length - 1; i >= 0; i--) {
        if (
          !prev[i].id &&
          String(prev[i].senderId) === String(currentUser.id)
        ) {
          const next = [...prev];
          next[i] = {
            ...next[i],
            id,
            status,
            ...(pendingReactions ? { reactions: pendingReactions } : {}),
          };
          if (pendingReactions) {
            delete pendingReactionsRef.current[id];
          }
          return next;
        }
      }
      return prev;
    });
    if (pendingReactions) {
      delete pendingReactionsRef.current[id];
    }
  };

  const onStatusQueueMessage = (msg) => {
    const update = JSON.parse(msg.body);
    if (!update.messageId || !update.status) return;
    applyStatusUpdate(update.messageId, update.status);
  };

  const onGroupTopicMessage = (msg) => {
    const notification = JSON.parse(msg.body);
    handleIncomingNotification(notification);
    loadGroups();
  };

  const onUserQueueMessage = (msg) => {
    const notification = JSON.parse(msg.body);

    if (notification.groupId) {
      const group = activeGroupRef.current;
      const isActiveGroup =
        viewModeRef.current === "groups" &&
        group &&
        String(group.id) === String(notification.groupId);

      if (isActiveGroup) {
        handleIncomingNotification(notification);
        clearUnreadForGroup(notification.groupId);
      } else {
        clearedUnreadGroupsRef.current.delete(String(notification.groupId));
        antdMessage.info(
          "Новое сообщение в группе «" +
            (notification.groupName || "группа") +
            "» от " +
            notification.senderName
        );
      }
      loadGroups();
      return;
    }

    const user = currentUserRef.current;
    const peerId =
      user && String(notification.senderId) === String(user.id)
        ? String(notification.recipientId || "")
        : String(notification.senderId || "");
    if (peerId) {
      cacheDirectMessages(peerId, [notificationToMessage(notification)]);
    }

    const active = activeContactRef.current;
    const isFromActivePeer =
      active && String(active.id) === String(notification.senderId);
    const isOwnToActivePeer =
      active &&
      user &&
      String(notification.senderId) === String(user.id) &&
      String(active.id) === String(notification.recipientId || "");

    if (isFromActivePeer || isOwnToActivePeer) {
      handleIncomingNotification(notification);
    } else if (
      !user ||
      String(notification.senderId) !== String(user.id)
    ) {
      antdMessage.info(
        "Новое сообщение от " + notification.senderName
      );
    }
    if (
      !String(userSearchRef.current || "").trim() &&
      notification.senderId &&
      user &&
      String(notification.senderId) !== String(user.id)
    ) {
      const id = String(notification.senderId);
      const isActivePeer =
        viewModeRef.current === "direct" &&
        active &&
        String(active.id) === id;
      if (!isActivePeer) {
        clearedUnreadPeersRef.current.delete(id);
      }
      setContacts((prev) => {
        const existing = (prev || []).find((c) => String(c.id) === id);
        const next = {
          ...(existing || {}),
          id,
          name:
            notification.senderName ||
            (existing && existing.name) ||
            id,
          newMessages: existing
            ? (existing.newMessages || 0) + (isActivePeer ? 0 : 1)
            : isActivePeer
            ? 0
            : 1,
        };
        if (isActivePeer) {
          clearedUnreadPeersRef.current.add(id);
          next.newMessages = 0;
        }
        return [next, ...(prev || []).filter((c) => String(c.id) !== id)];
      });
    }
    loadConversations();
  };

  const refreshGroupMessages = (delayMs = 200) => {
    if (groupRefreshTimerRef.current) {
      window.clearTimeout(groupRefreshTimerRef.current);
      groupRefreshTimerRef.current = null;
    }

    groupRefreshTimerRef.current = window.setTimeout(() => {
      groupRefreshTimerRef.current = null;
      const group = activeGroupRef.current;
      const user = currentUserRef.current;
      if (!group || !group.id || !user || !user.id) {
        return;
      }
      findGroupMessages(String(group.id), String(user.id))
        .then((serverMsgs) => {
          const serverList = (serverMsgs || []).map(normalizeMessage);
          setMessages((prev) => {
            const merged = serverList.map((server) => {
              const local = prev.find(
                (item) =>
                  (item.id &&
                    server.id &&
                    String(item.id) === String(server.id)) ||
                  isSameGroupMessage(item, server)
              );
              return local ? mergeChatMessages(server, local) : server;
            });
            const pending = prev
              .filter(
                (item) =>
                  !item.id && String(item.groupId) === String(group.id)
              )
              .filter(
                (item) => !merged.some((server) => isSameGroupMessage(server, item))
              )
              .map(normalizeMessage);
            return [...merged, ...pending];
          });
        })
        .catch((error) => console.log(error));
    }, delayMs);
  };

  const scheduleGroupRefresh = () => {
    refreshGroupMessages(500);
  };

  const buildReplyFields = (target) => {
    if (!target || !target.id || target.deleted || isFileLikeMessage(target)) {
      return null;
    }
    const content = String(target.content || "").trim();
    return {
      replyToMessageId: String(target.id),
      replyToSenderId: target.senderId ? String(target.senderId) : "",
      replyToSenderName:
        target.senderName ||
        (userById(target.senderId) || {}).name ||
        "Участник",
      replyToContent:
        content.length > 240 ? content.slice(0, 240) + "…" : content,
    };
  };

  const startReply = (msg) => {
    if (!canChat || !msg || !msg.id || msg.deleted || isFileLikeMessage(msg)) {
      return;
    }
    cancelMessageEdit();
    setReplyToMessage(normalizeMessage(msg));
    const input = document.querySelector(
      '#frame .message-input input[name="user_input"]'
    );
    if (input && typeof input.focus === "function") {
      input.focus();
    }
  };

  const cancelReply = () => {
    setReplyToMessage(null);
  };

  const scrollToMessage = (messageId) => {
    if (!messageId) return;
    const el = document.getElementById("chat-message-" + String(messageId));
    if (!el) {
      antdMessage.info("Исходное сообщение не найдено в ленте");
      return;
    }
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedMessageId(String(messageId));
    window.setTimeout(() => {
      setHighlightedMessageId((prev) =>
        prev === String(messageId) ? null : prev
      );
    }, 1600);
  };

  const sendMessage = (msg) => {
    if (!currentUser || !currentUser.id || msg.trim() === "") {
      return;
    }

    stopTyping();

    if (isGroupMode) {
      if (!activeGroup || !activeGroup.id) return;
      if (!isStompReady()) {
        antdMessage.warning("Нет соединения с сервером. Подождите...");
        return;
      }
      const groupId = String(activeGroup.id);
      const userId = String(currentUser.id);
      const replyFields = buildReplyFields(replyToMessage);
      const chatMessage = {
        type: "TEXT",
        groupId,
        groupName: activeGroup.name,
        senderId: userId,
        senderName: currentUser.name,
        content: msg,
        timestamp: new Date().toISOString(),
        ...(replyFields || {}),
      };
      stompClient.send("/app/group-chat", {}, JSON.stringify(chatMessage));
      appendMessage(chatMessage);
      setReplyToMessage(null);
      scheduleGroupRefresh();
      return;
    }

    if (!stompClient) return;
    if (!activeContact) return;
    const replyFields = buildReplyFields(replyToMessage);
    const chatMessage = {
      type: "TEXT",
      senderId: String(currentUser.id),
      recipientId: String(activeContact.id),
      senderName: currentUser.name,
      senderLogin: resolveUserLogin(currentUser),
      recipientName: activeContact.name,
      recipientLogin:
        activeContact.login || activeContact.username || "",
      content: msg,
      status: "SENT",
      timestamp: new Date(),
      ...(replyFields || {}),
    };
    stompClient.send("/app/chat", {}, JSON.stringify(chatMessage));
    appendMessage(chatMessage);
    setReplyToMessage(null);
    cacheDirectMessages(activeContact.id, [chatMessage]);
    loadConversations();
  };

  const sendFileMessage = (fileMeta) => {
    if (!currentUser || !currentUser.id) return;

    const fileId = String((fileMeta && (fileMeta.id || fileMeta.fileId)) || "");
    const fileName =
      (fileMeta && (fileMeta.fileName || fileMeta.name)) || "file";
    if (!fileId) {
      antdMessage.error("Ошибка загрузки: нет id файла");
      return;
    }

    if (isGroupMode) {
      if (!activeGroup || !activeGroup.id) return;
      if (!isStompReady()) {
        antdMessage.warning("Нет соединения с сервером. Подождите...");
        return;
      }
      const groupId = String(activeGroup.id);
      const userId = String(currentUser.id);
      const replyFields = buildReplyFields(replyToMessage);
      const chatMessage = {
        type: "FILE",
        groupId,
        groupName: activeGroup.name,
        senderId: userId,
        senderName: currentUser.name,
        content: fileName,
        fileId,
        fileName,
        fileSize: fileMeta.fileSize,
        contentType: fileMeta.contentType,
        timestamp: new Date().toISOString(),
        ...(replyFields || {}),
      };
      stompClient.send("/app/group-chat", {}, JSON.stringify(chatMessage));
      appendMessage(chatMessage);
      setReplyToMessage(null);
      scheduleGroupRefresh();
      return;
    }

    if (!stompClient) return;
    if (!activeContact) return;
    const replyFields = buildReplyFields(replyToMessage);
    const chatMessage = {
      type: "FILE",
      senderId: String(currentUser.id),
      recipientId: String(activeContact.id),
      senderName: currentUser.name,
      senderLogin: resolveUserLogin(currentUser),
      recipientName: activeContact.name,
      recipientLogin:
        activeContact.login || activeContact.username || "",
      content: fileName,
      fileId,
      fileName,
      fileSize: fileMeta.fileSize,
      contentType: fileMeta.contentType,
      status: "SENT",
      timestamp: new Date(),
      ...(replyFields || {}),
    };
    stompClient.send("/app/chat", {}, JSON.stringify(chatMessage));
    appendMessage(chatMessage);
    setReplyToMessage(null);
    cacheDirectMessages(activeContact.id, [chatMessage]);
    loadConversations();
  };

  const attachAndSendFile = (file) => {
    if (!file || !currentUser || !currentUser.id || !canChat) return;

    const maxBytes = 10 * 1024 * 1024;
    if (file.size > maxBytes) {
      antdMessage.error("Файл слишком большой (макс. 10 МБ)");
      return;
    }

    setUploading(true);
    const uploadPromise = isGroupMode
      ? uploadGroupFile(file, String(currentUser.id), String(activeGroup.id))
      : uploadChatFile(file, String(currentUser.id), String(activeContact.id));

    uploadPromise
      .then((fileMeta) => sendFileMessage(fileMeta))
      .catch((error) => {
        antdMessage.error(
          (error && error.message) || "Не удалось загрузить файл"
        );
      })
      .finally(() => setUploading(false));
  };

  const handleFileSelected = (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    attachAndSendFile(file);
  };

  const buildPastedImageName = (mime) => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp =
      d.getFullYear() +
      pad(d.getMonth() + 1) +
      pad(d.getDate()) +
      "-" +
      pad(d.getHours()) +
      pad(d.getMinutes()) +
      pad(d.getSeconds());
    let ext = "png";
    if (mime === "image/jpeg") ext = "jpg";
    else if (mime === "image/gif") ext = "gif";
    else if (mime === "image/webp") ext = "webp";
    else if (mime === "image/png") ext = "png";
    return "pasted-image-" + stamp + "." + ext;
  };

  const handleComposerPaste = (event) => {
    if (!canChat || uploading) return;
    const clipboard = event.clipboardData;
    if (!clipboard) return;

    let imageFile = null;
    const items = clipboard.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item && item.type && item.type.indexOf("image/") === 0) {
          const file = item.getAsFile();
          if (file) {
            imageFile = file;
            break;
          }
        }
      }
    }
    if (!imageFile && clipboard.files && clipboard.files.length) {
      for (let i = 0; i < clipboard.files.length; i++) {
        const file = clipboard.files[i];
        if (file && file.type && file.type.indexOf("image/") === 0) {
          imageFile = file;
          break;
        }
      }
    }
    if (!imageFile) return;

    event.preventDefault();
    const mime = imageFile.type || "image/png";
    const namedFile = new File([imageFile], buildPastedImageName(mime), {
      type: mime,
      lastModified: Date.now(),
    });
    attachAndSendFile(namedFile);
  };

  const formatFileSize = (bytes) => {
    if (!bytes && bytes !== 0) return "";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  };

  const userById = (userId) =>
    allUsers.find((user) => String(user.id) === String(userId));

  const openComments = (msg) => {
    if (!isGroupMode || !msg || !msg.id || !isFileLikeMessage(msg)) {
      return;
    }
    setIncomingComment(null);
    setCommentsMessage(msg);
    setCommentsModalVisible(true);
  };

  const handleCommentCountChange = (messageId, count) => {
    setMessages((prev) =>
      prev.map((item) =>
        String(item.id) === String(messageId)
          ? { ...item, commentCount: count }
          : item
      )
    );
  };

  const applyReactionUpdate = (messageId, reactions) => {
    const key = String(messageId);
    setMessages((prev) => {
      const hasMatch = prev.some((item) => String(item.id) === key);
      if (hasMatch) {
        return prev.map((item) =>
          String(item.id) === key ? { ...item, reactions } : item
        );
      }
      pendingReactionsRef.current[key] = reactions;
      return prev;
    });
  };

  const cancelMessageEdit = () => {
    setEditingMessageId(null);
    setEditDraft("");
  };

  const applyMessageDelete = (update) => {
    const messageId = String(update.messageId || "");
    if (!messageId) return;
    setMessages((prev) => {
      const next = prev.map((item) => {
        if (String(item.id) === messageId) {
          return {
            ...item,
            deleted: true,
            deletedAt: update.deletedAt || item.deletedAt,
            content: "",
            type: "TEXT",
            fileId: "",
            fileName: "",
            fileSize: 0,
            contentType: "",
            edited: false,
            editedAt: null,
            reactions: [],
            commentCount: 0,
          };
        }
        if (String(item.replyToMessageId || "") === messageId) {
          return {
            ...item,
            replyToDeleted: true,
            replyToContent: "",
          };
        }
        return item;
      });
      if (
        viewModeRef.current !== "groups" &&
        activeContactRef.current &&
        activeContactRef.current.id
      ) {
        replaceDirectMessagesCache(
          String(activeContactRef.current.id),
          next
        );
      }
      return next;
    });
    if (
      replyToMessage &&
      String(replyToMessage.id) === messageId
    ) {
      setReplyToMessage(null);
    }
    if (
      commentsMessage &&
      String(commentsMessage.id) === messageId
    ) {
      setCommentsModalVisible(false);
      setCommentsMessage(null);
    }
    if (editingMessageId && String(editingMessageId) === messageId) {
      cancelMessageEdit();
    }
  };

  const applyMessageEdit = (update) => {
    if (!update || !update.messageId) return;
    if (update.deleted) {
      applyMessageDelete(update);
      return;
    }
    setMessages((prev) =>
      prev.map((item) => {
        if (String(item.id) !== String(update.messageId)) {
          return item;
        }
        const next = {
          ...item,
          content: update.content,
          edited: update.edited,
          editedAt: update.editedAt,
        };
        if (update.replyToDeleted) {
          next.replyToDeleted = true;
          next.replyToContent =
            update.replyToContent != null ? update.replyToContent : "";
          if (update.replyToSenderName) {
            next.replyToSenderName = update.replyToSenderName;
          }
        }
        return next;
      })
    );
  };
  applyMessageEditRef.current = applyMessageEdit;

  const startMessageEdit = (msg) => {
    if (!canEditMessage(msg, currentUser)) return;
    setEditingMessageId(msg.id);
    setEditDraft(msg.content || "");
    setReactionPickerId(null);
  };

  const saveMessageEdit = (msg) => {
    const content = editDraft.trim();
    if (!content || !msg.id || !currentUser || !currentUser.id) {
      return;
    }
    editMessage(String(msg.id), String(currentUser.id), content)
      .then((updated) => {
        applyMessageEdit({
          messageId: updated.id,
          content: updated.content,
          edited: updated.edited,
          editedAt: updated.editedAt,
        });
        cancelMessageEdit();
      })
      .catch((error) => {
        antdMessage.error(
          (error && error.message) || "Не удалось изменить сообщение"
        );
      });
  };

  const confirmDeleteMessage = (msg) => {
    if (!canDeleteMessage(msg, currentUser)) return;
    Modal.confirm({
      title: "Удалить сообщение?",
      content: "Сообщение будет удалено у всех участников переписки.",
      okText: "Удалить",
      okType: "danger",
      cancelText: "Отмена",
      onOk: () =>
        deleteMessage(String(msg.id), String(currentUser.id))
          .then((updated) => {
            applyMessageDelete({
              messageId: updated.id || msg.id,
              deleted: true,
              deletedAt: updated.deletedAt,
            });
          })
          .catch((error) => {
            antdMessage.error(
              (error && error.message) || "Не удалось удалить сообщение"
            );
            return Promise.reject(error);
          }),
    });
  };

  const renderEditedLabel = (item) => {
    if (!item.edited || item.deleted) return null;
    const label = formatEditedAt(item.editedAt);
    return (
      <span className="edited-label" title={label ? "Изменено " + label : ""}>
        изменено{label ? " · " + label : ""}
      </span>
    );
  };

  const renderMessageEditControls = (msg) => {
    if (editingMessageId === msg.id) return null;
    const canEdit = canEditMessage(msg, currentUser);
    const canDelete = canDeleteMessage(msg, currentUser);
    if (!canEdit && !canDelete) return null;
    return (
      <span className="message-action-btns">
        {canEdit ? (
          <button
            type="button"
            className="message-edit-btn"
            aria-label="Изменить сообщение"
            onClick={() => startMessageEdit(msg)}
          >
            <i className="fa fa-pencil" aria-hidden="true" />
          </button>
        ) : null}
        {canDelete ? (
          <button
            type="button"
            className="message-delete-btn"
            aria-label="Удалить сообщение"
            onClick={() => confirmDeleteMessage(msg)}
          >
            <i className="fa fa-trash" aria-hidden="true" />
          </button>
        ) : null}
      </span>
    );
  };

  const renderMessageEditForm = (msg) => {
    if (editingMessageId !== msg.id) return null;
    return (
      <div className="message-edit-form">
        <Input.TextArea
          value={editDraft}
          onChange={(e) => setEditDraft(e.target.value)}
          autoSize={{ minRows: 2, maxRows: 6 }}
          onPressEnter={(e) => {
            if (!e.shiftKey) {
              e.preventDefault();
              saveMessageEdit(msg);
            }
          }}
        />
        <div className="message-edit-actions">
          <Button size="small" onClick={cancelMessageEdit}>
            Отмена
          </Button>
          <Button
            size="small"
            type="primary"
            disabled={!editDraft.trim()}
            onClick={() => saveMessageEdit(msg)}
          >
            Сохранить
          </Button>
        </div>
      </div>
    );
  };

  const handleToggleReaction = (msg, emoji) => {
    if (!msg.id || !currentUser || !currentUser.id) return;
    toggleMessageReaction(String(msg.id), String(currentUser.id), emoji)
      .then((reactions) => applyReactionUpdate(String(msg.id), reactions || []))
      .catch((error) => console.log(error));
  };

  const formatReactionTitle = (reaction) => {
    const names = (reaction.userIds || []).map((userId) => {
      const user = userById(userId);
      return user ? user.name : userId;
    });
    return names.join(", ");
  };

  const getMyReactionEmoji = (msg) => {
    const userId = String(currentUser.id);
    for (const reaction of msg.reactions || []) {
      if ((reaction.userIds || []).some((id) => String(id) === userId)) {
        return reaction.emoji;
      }
    }
    return null;
  };

  const renderMessageReactions = (msg) => {
    if (!msg.id || msg.deleted) return null;
    const reactions = msg.reactions || [];
    const userId = String(currentUser.id);
    const showPicker = reactionPickerId === msg.id;
    const myReaction = getMyReactionEmoji(msg);

    return (
      <div className="message-reactions">
        {reactions.map((reaction) => {
          const mine = (reaction.userIds || []).some(
            (id) => String(id) === userId
          );
          return (
            <button
              key={reaction.emoji}
              type="button"
              className={"reaction-chip" + (mine ? " mine" : "")}
              onClick={() => handleToggleReaction(msg, reaction.emoji)}
              title={formatReactionTitle(reaction)}
            >
              <span className="reaction-emoji">{reaction.emoji}</span>
              {reaction.count > 1 && (
                <span className="reaction-count">{reaction.count}</span>
              )}
            </button>
          );
        })}
        <button
          type="button"
          className="reaction-add-btn"
          aria-label="Добавить реакцию"
          onClick={() =>
            setReactionPickerId(showPicker ? null : msg.id)
          }
        >
          <i className="fa fa-smile-o" aria-hidden="true" />
        </button>
        {showPicker && (
          <div className="reaction-picker">
            {QUICK_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className={
                  "reaction-picker-item" +
                  (myReaction === emoji ? " selected" : "")
                }
                aria-label={"Реакция " + emoji}
                onClick={() => {
                  handleToggleReaction(msg, emoji);
                  setReactionPickerId(null);
                }}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderCommentsButton = (msg) => {
    if (!isGroupMode || !msg.id || msg.deleted || !isFileLikeMessage(msg)) {
      return null;
    }
    const count = msg.commentCount || 0;
    return (
      <button
        type="button"
        className="message-comments-btn"
        onClick={() => openComments(msg)}
      >
        <i className="fa fa-comment-o" aria-hidden="true" />{" "}
        {count > 0
          ? count +
            " " +
            (count === 1
              ? "комментарий"
              : count < 5
              ? "комментария"
              : "комментариев")
          : "Комментарий"}
      </button>
    );
  };

  const renderReplyButton = (msg) => {
    if (!canChat || !msg.id || msg.deleted || isFileLikeMessage(msg)) {
      return null;
    }
    return (
      <button
        type="button"
        className="message-reply-btn"
        onClick={() => startReply(msg)}
        aria-label="Ответить"
        title="Ответить"
      >
        <i className="fa fa-reply" aria-hidden="true" /> Ответить
      </button>
    );
  };

  const renderReplyQuote = (msg) => {
    if (!msg.replyToMessageId) return null;
    const quoteDeleted = !!msg.replyToDeleted;
    const author =
      msg.replyToSenderName ||
      (userById(msg.replyToSenderId) || {}).name ||
      "Участник";
    const preview = quoteDeleted
      ? "Сообщение удалено"
      : msg.replyToContent || "Сообщение";
    return (
      <button
        type="button"
        className={
          "message-reply-quote" + (quoteDeleted ? " deleted" : "")
        }
        onClick={() => {
          if (!quoteDeleted) {
            scrollToMessage(msg.replyToMessageId);
          }
        }}
        title={quoteDeleted ? "Исходное сообщение удалено" : "Перейти к сообщению"}
        disabled={quoteDeleted}
      >
        <span className="message-reply-quote-author">{author}</span>
        <span className="message-reply-quote-text">{preview}</span>
      </button>
    );
  };

  const renderGroupReadReceipt = (msg) => {
    if (!isGroupMode) return null;
    if (String(msg.senderId) !== String(currentUser.id)) return null;

    const label = formatReadersLabel(msg, (userId) => {
      const user = userById(userId);
      return user ? user.name : null;
    });
    if (!label) return null;

    return (
      <span className="read-receipt-label" title={label}>
        {label}
      </span>
    );
  };

  const renderMessageStatus = (msg) => {
    if (isGroupMode) return null;
    if (String(msg.senderId) !== String(currentUser.id)) return null;

    const raw = msg.status || "SENT";
    const status = raw === "RECEIVED" ? "SENT" : raw;

    let label;
    let className;
    switch (status) {
      case "READ":
        label = "Прочитано";
        className = "read";
        break;
      case "DELIVERED":
        label = "Доставлено";
        className = "delivered";
        break;
      default:
        label = "Отправлено";
        className = "sent";
    }

    return (
      <span
        className={"message-status message-status-" + className}
        title={label}
        aria-label={label}
      >
        <i className="fa fa-check" aria-hidden="true" />
        {(status === "DELIVERED" || status === "READ") && (
          <i className="fa fa-check message-status-second" aria-hidden="true" />
        )}
      </span>
    );
  };

  const renderMessageToolbar = (msg) => {
    const hasReactionChips = (msg.reactions || []).some(
      (reaction) => reaction && reaction.count > 0
    );
    const isEditing = editingMessageId === msg.id;
    return (
      <div
        className={
          "message-toolbar" +
          (hasReactionChips || isEditing ? " is-visible" : "")
        }
      >
        {renderMessageReactions(msg)}
        {renderMessageStatus(msg)}
        {renderGroupReadReceipt(msg)}
        {renderCommentsButton(msg)}
        <div className="message-toolbar-actions">
          {renderReplyButton(msg)}
          {renderMessageEditControls(msg)}
        </div>
      </div>
    );
  };

  const renderMessageContent = (msg) => {
    const normalized = normalizeMessage(msg);
    const isFile = isFileLikeMessage(normalized);
    const senderLabel =
      isGroupMode &&
      String(normalized.senderId) !== String(currentUser.id) ? (
        <span className="group-sender-name">
          {normalized.senderName ||
            (userById(normalized.senderId) || {}).name ||
            "Участник"}
        </span>
      ) : null;

    if (normalized.deleted) {
      return (
        <>
          <div className="message-main">
            {senderLabel}
            <p className="message-text message-deleted">Сообщение удалено</p>
          </div>
          <div className="message-toolbar">
            {renderMessageStatus(normalized)}
            {renderGroupReadReceipt(normalized)}
          </div>
        </>
      );
    }

    if (!isFile) {
      return (
        <>
          <div className="message-main">
            {senderLabel}
            {renderReplyQuote(normalized)}
            {editingMessageId === normalized.id ? (
              renderMessageEditForm(normalized)
            ) : (
              <>
                <p className="message-text">{normalized.content}</p>
                {renderEditedLabel(normalized)}
              </>
            )}
          </div>
          {renderMessageToolbar(normalized)}
        </>
      );
    }

    const fileLabel =
      normalized.fileName || normalized.content || "Скачать файл";

    if (!normalized.fileId) {
      return (
        <>
          <div className="message-main">
            {senderLabel}
            {renderReplyQuote(normalized)}
            <p className="message-text">{fileLabel}</p>
          </div>
          {renderMessageToolbar(normalized)}
        </>
      );
    }

    const fileUrl = getChatFileUrl(normalized.fileId);
    const isImage =
      normalized.contentType &&
      normalized.contentType.startsWith("image/");

    if (isImage) {
      return (
        <>
          <div className="message-main">
            <div className="file-message file-image">
              {senderLabel}
              {renderReplyQuote(normalized)}
              <a
                className="chat-file-image-wrap"
                href={fileUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={fileLabel}
              >
                <img
                  className="chat-file-image"
                  src={fileUrl}
                  alt={fileLabel}
                />
              </a>
              <span className="chat-file-caption">{fileLabel}</span>
            </div>
          </div>
          {renderMessageToolbar(normalized)}
        </>
      );
    }

    return (
      <>
        <div className="message-main">
          <div className="file-message file-attachment">
            {senderLabel}
            {renderReplyQuote(normalized)}
            <a
              className="chat-file-link"
              href={fileUrl}
              target="_blank"
              rel="noopener noreferrer"
              download={fileLabel}
            >
              <i className="fa fa-paperclip" aria-hidden="true" /> {fileLabel}
            </a>
            <span className="chat-file-size">
              {formatFileSize(normalized.fileSize)}
            </span>
          </div>
        </div>
        {renderMessageToolbar(normalized)}
      </>
    );
  };

  const loadContacts = () => {
    if (!currentUser || !currentUser.id) return;

    const query = String(userSearchRef.current || "").trim();
    if (!query) {
      loadConversations();
      return;
    }

    setUserSearchLoading(true);
    findUsers(query)
      .then((users) => {
        const others = (users || []).filter(
          (contact) => String(contact.id) !== String(currentUser.id)
        );
        setAllUsers((prev) => {
          const byId = {};
          (prev || []).forEach((u) => {
            byId[String(u.id)] = u;
          });
          others.forEach((u) => {
            byId[String(u.id)] = { ...byId[String(u.id)], ...u };
          });
          return Object.values(byId);
        });
        return Promise.all(
          others.map((contact) =>
            countNewMessages(contact.id, currentUser.id)
              .then((count) => {
                const id = String(contact.id);
                const activeId =
                  viewModeRef.current === "direct" &&
                  activeContactRef.current &&
                  String(activeContactRef.current.id);
                const keepCleared =
                  (activeId && id === activeId) ||
                  clearedUnreadPeersRef.current.has(id);
                const serverCount = Number(count) || 0;
                contact.newMessages = keepCleared ? 0 : serverCount;
                if (keepCleared && serverCount === 0) {
                  clearedUnreadPeersRef.current.delete(id);
                }
                return contact;
              })
              .catch(() => {
                contact.newMessages = 0;
                return contact;
              })
          )
        );
      })
      .then((users) => {
        setContacts(sortUsers(users || []));
      })
      .catch((error) => {
        console.log(error);
        setContacts([]);
      })
      .finally(() => setUserSearchLoading(false));
  };

  const loadConversations = () => {
    if (!currentUser || !currentUser.id) return;
    if (String(userSearchRef.current || "").trim()) return;

    const seq = ++conversationsLoadSeqRef.current;
    getConversations(String(currentUser.id))
      .then((users) => {
        if (seq !== conversationsLoadSeqRef.current) return;
        const activeId =
          viewModeRef.current === "direct" &&
          activeContactRef.current &&
          String(activeContactRef.current.id);
        setAllUsers((prev) => {
          const byId = {};
          (prev || []).forEach((u) => {
            byId[String(u.id)] = u;
          });
          (users || []).forEach((u) => {
            const prevUser = byId[String(u.id)] || {};
            byId[String(u.id)] = {
              ...prevUser,
              ...u,
              login: u.login || u.username || prevUser.login || prevUser.username,
              username:
                u.username || u.login || prevUser.username || prevUser.login,
              name: userDisplayName({
                ...prevUser,
                ...u,
                login: u.login || u.username || prevUser.login || prevUser.username,
              }),
            };
          });
          return Object.values(byId);
        });
        setContacts((prev) => {
          const prevById = {};
          (prev || []).forEach((u) => {
            prevById[String(u.id)] = u;
          });
          return (users || []).map((user) => {
            const prevUser = prevById[String(user.id)] || {};
            const login =
              user.login ||
              user.username ||
              prevUser.login ||
              prevUser.username ||
              "";
            const id = String(user.id);
            const serverCount = Number(user.newMessages) || 0;
            const merged = {
              ...prevUser,
              ...user,
              login,
              username: user.username || user.login || prevUser.username || login,
              name: userDisplayName({ ...prevUser, ...user, login }),
              newMessages: serverCount,
            };
            const keepCleared =
              (activeId && id === activeId) ||
              clearedUnreadPeersRef.current.has(id);
            if (keepCleared) {
              merged.newMessages = 0;
              if (serverCount === 0) {
                clearedUnreadPeersRef.current.delete(id);
              }
            }
            return merged;
          });
        });
      })
      .catch((error) => {
        if (seq !== conversationsLoadSeqRef.current) return;
        console.log(error);
        setContacts([]);
      });
  };

  const onUserSearchChange = (value) => {
    setUserSearch(value);
    userSearchRef.current = value;
    if (userSearchTimerRef.current) {
      window.clearTimeout(userSearchTimerRef.current);
    }
    userSearchTimerRef.current = window.setTimeout(() => {
      userSearchTimerRef.current = null;
      loadContacts();
    }, 300);
  };

  const loadGroups = () => {
    if (!currentUser || !currentUser.id) return;
    const seq = ++groupsLoadSeqRef.current;
    getGroups(String(currentUser.id))
      .then((items) => {
        if (seq !== groupsLoadSeqRef.current) return;
        const list = items || [];
        const activeId =
          viewModeRef.current === "groups" &&
          activeGroupRef.current &&
          String(activeGroupRef.current.id);
        const normalized = list.map((group) => {
          const next = { ...group, id: String(group.id) };
          const serverCount = Number(next.unreadCount) || 0;
          next.unreadCount = serverCount;
          const keepCleared =
            (activeId && String(next.id) === activeId) ||
            clearedUnreadGroupsRef.current.has(String(next.id));
          if (keepCleared) {
            next.unreadCount = 0;
            if (serverCount === 0) {
              clearedUnreadGroupsRef.current.delete(String(next.id));
            }
          }
          return next;
        });
        setGroups(normalized);
        setActiveGroup((prev) => {
          if (!prev || !prev.id) return prev;
          const updated = normalized.find(
            (group) => String(group.id) === String(prev.id)
          );
          if (!updated) return null;
          return {
            ...prev,
            ...updated,
            id: String(updated.id),
            unreadCount: 0,
            memberCount:
              updated.memberCount != null
                ? updated.memberCount
                : prev.memberCount,
          };
        });
      })
      .catch((error) => {
        if (seq !== groupsLoadSeqRef.current) return;
        console.log(error);
      });
  };

  const selectContact = (contact) => {
    stopTyping();
    cancelMessageEdit();
    setReplyToMessage(null);
    setViewMode("direct");
    viewModeRef.current = "direct";
    setActiveGroup(null);
    activeGroupRef.current = null;
    const peerId = String(contact.id);
    const nextContact = {
      ...contact,
      id: peerId,
      newMessages: 0,
    };
    activeContactRef.current = nextContact;
    const cached = getCachedDirectMessages(peerId);
    setMessages(cached);
    clearUnreadForContact(peerId);
    setActiveContact(nextContact);
  };

  const selectGroup = (group) => {
    stopTyping();
    cancelMessageEdit();
    setReplyToMessage(null);
    setViewMode("groups");
    viewModeRef.current = "groups";
    setActiveContact(null);
    activeContactRef.current = null;
    const selected = {
      ...group,
      id: String(group.id),
      unreadCount: 0,
    };
    activeGroupRef.current = selected;
    setActiveGroup(selected);
    clearUnreadForGroup(selected.id);
    setMessages([]);
    // Messages load via activeGroup effect (avoids parallel loadGroups race).
  };

  const typingLabel = isGroupMode
    ? formatTypingLabel(Object.values(groupTypers))
    : directTyper
    ? formatTypingLabel([directTyper.name])
    : "";

  if (!currentUser || !currentUser.id) {
    return (
      <div className="chat-page">
        <div className="chat-loading">
          <div className="chat-loading-spinner" />
          <span>Загрузка чата...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="chat-page">
    <div id="frame">
      <CreateGroupModal
        visible={createGroupVisible}
        currentUser={currentUser}
        onClose={() => setCreateGroupVisible(false)}
        onCreated={(group) => {
          loadGroups();
          selectGroup({
            id: group.id,
            name: group.name,
            type: group.type,
            myRole: group.myRole,
          });
        }}
      />
      <GroupMembersModal
        visible={membersModalVisible}
        groupId={activeGroup && activeGroup.id}
        currentUser={currentUser}
        knownUsers={[...contacts, ...allUsers]}
        nameHints={(messages || []).reduce((acc, msg) => {
          if (msg && msg.senderId && msg.senderName) {
            acc[String(msg.senderId)] = msg.senderName;
          }
          return acc;
        }, {})}
        onClose={() => setMembersModalVisible(false)}
        onUpdated={(patch) => {
          if (patch && patch.memberCount != null) {
            const targetId = String(patch.groupId || "");
            setActiveGroup((prev) => {
              if (!prev || (targetId && String(prev.id) !== targetId)) {
                return prev;
              }
              return { ...prev, memberCount: patch.memberCount };
            });
            setGroups((prev) =>
              (prev || []).map((group) =>
                String(group.id) === targetId
                  ? { ...group, memberCount: patch.memberCount }
                  : group
              )
            );
          }
          loadGroups();
        }}
      />
      <MessageCommentsModal
        visible={commentsModalVisible}
        message={commentsMessage}
        groupId={activeGroup && activeGroup.id}
        currentUser={currentUser}
        allUsers={allUsers}
        wsConnected={wsConnected}
        incomingComment={incomingComment}
        incomingCommentRead={incomingCommentRead}
        sendComment={sendGroupComment}
        onClose={() => {
          setCommentsModalVisible(false);
          setCommentsMessage(null);
          setIncomingComment(null);
          setIncomingCommentRead(null);
        }}
        onCommentCountChange={handleCommentCountChange}
      />

      <div id="sidepanel">
        <div id="profile" className="chat-user-card">
          <div className="wrap">
            <UserAvatar
              id="profile-img"
              src={currentUser.profilePicture}
              className="online"
              alt={currentUser.name || "Профиль"}
            />
            <div className="chat-user-info">
              <p className="chat-user-name">
                {userDisplayName(currentUser)}
              </p>
              {userLoginLabel(currentUser) ? (
                <span className="chat-user-login">
                  @{userLoginLabel(currentUser)}
                </span>
              ) : null}
              <span className="chat-user-status">В сети</span>
            </div>
          </div>
        </div>

        <div className="chat-tabs">
          <button
            type="button"
            className={viewMode === "direct" ? "active" : ""}
            onClick={() => {
              stopTyping();
              setViewMode("direct");
              viewModeRef.current = "direct";
              setActiveContact(null);
              activeContactRef.current = null;
              setActiveGroup(null);
              activeGroupRef.current = null;
              setMessages([]);
            }}
          >
            Чаты
          </button>
          <button
            type="button"
            className={viewMode === "groups" ? "active" : ""}
            onClick={() => {
              stopTyping();
              setViewMode("groups");
              viewModeRef.current = "groups";
              setActiveContact(null);
              activeContactRef.current = null;
              loadGroups();
            }}
          >
            Группы
          </button>
        </div>

        {isGroupMode && (
          <div className="groups-toolbar">
            <Button
              type="primary"
              size="small"
              block
              onClick={() => setCreateGroupVisible(true)}
            >
              Создать группу
            </Button>
          </div>
        )}

        {!isGroupMode && (
          <div className="user-search">
            <Input
              allowClear
              value={userSearch}
              onChange={(e) => onUserSearchChange(e.target.value)}
              placeholder="Найти по логину..."
              prefix={<i className="fa fa-search" aria-hidden="true" />}
            />
            {userSearchLoading && (
              <div className="user-search-hint">Поиск...</div>
            )}
            {!userSearchLoading &&
              String(userSearch || "").trim() &&
              contacts.length === 0 && (
                <div className="user-search-hint">Пользователи не найдены</div>
              )}
            {!userSearchLoading &&
              !String(userSearch || "").trim() &&
              contacts.length === 0 && (
              <div className="user-search-hint">
                Пока нет чатов. Введите логин, чтобы начать переписку.
              </div>
            )}
          </div>
        )}

        <div id="contacts">
          <ul>
            {!isGroupMode &&
              contacts.map((contact) => (
                <li
                  key={contact.id}
                  onClick={() => selectContact(contact)}
                  className={
                    activeContact && contact.id === activeContact.id
                      ? "contact active"
                      : "contact"
                  }
                >
                  <div className="wrap">
                    <span
                      className={
                        contact.online
                          ? "contact-status online"
                          : "contact-status offline"
                      }
                    />
                    <UserAvatar src={contact.profilePicture} alt={contact.name} />
                    <div className="meta">
                      <p className="name">
                        {userDisplayName(contact)}
                      </p>
                      {userLoginLabel(contact) ? (
                        <p className="login">@{userLoginLabel(contact)}</p>
                      ) : null}
                      <p
                        className={
                          contact.online ? "status online" : "status offline"
                        }
                      >
                        {contact.online ? "в сети" : "не в сети"}
                      </p>
                      {contact.newMessages > 0 && (
                        <span className="unread-badge">
                          {contact.newMessages}
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              ))}

            {groups.length > 0 && !isGroupMode && (
              <li className="sidebar-section-label" aria-hidden="true">
                Группы
              </li>
            )}

            {groups.map((group) => (
                <li
                  key={group.id}
                  onClick={() => selectGroup(group)}
                  className={
                    activeGroup && String(group.id) === String(activeGroup.id)
                      ? "contact active"
                      : "contact"
                  }
                >
                  <div className="wrap">
                    <span className="contact-status online group-icon">
                      <i className="fa fa-users" aria-hidden="true" />
                    </span>
                    <div className="meta">
                      <p className="name">{group.name}</p>
                      <p className="status">
                        {group.type === "OPEN" ? "открытая" : "закрытая"} ·{" "}
                        {group.memberCount} уч.
                        {group.myRole === "OWNER" || group.myRole === "ADMIN"
                          ? " · админ"
                          : ""}
                      </p>
                      {group.unreadCount > 0 && (
                        <span className="unread-badge">
                          {group.unreadCount}
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              ))}
          </ul>
        </div>

        <div id="bottom-bar">
          <button
            id="addcontact"
            type="button"
            onClick={() => props.history.push("/profile")}
          >
            <i className="fa fa-user fa-fw" aria-hidden="true" />{" "}
            <span>Профиль</span>
          </button>
          <button
            id="settings"
            type="button"
            onClick={() => {
              clearAuthTokens();
              props.history.push("/login");
            }}
          >
            <i className="fa fa-sign-out fa-fw" aria-hidden="true" />{" "}
            <span>Выйти</span>
          </button>
        </div>
      </div>

      <div className="content">
        <div className="contact-profile chat-header">
          {!isGroupMode && activeContact && (
            <div className="chat-header-main">
              <UserAvatar src={activeContact.profilePicture} alt={activeContact.name} />
              <div className="chat-header-text">
                <p className="chat-header-title">
                  {userDisplayName(activeContact)}
                </p>
                {userLoginLabel(activeContact) ? (
                  <span className="chat-header-login">
                    @{userLoginLabel(activeContact)}
                  </span>
                ) : null}
                <span
                  className={
                    typingLabel
                      ? "chat-header-subtitle typing"
                      : "chat-header-subtitle " +
                        (activeContact.online ? "online" : "offline")
                  }
                >
                  {typingLabel ||
                    (activeContact.online ? "В сети" : "Не в сети")}
                </span>
              </div>
            </div>
          )}
          {isGroupMode && activeGroup && (
            <div className="chat-header-main">
              <span className="chat-header-group-avatar">
                <i className="fa fa-users" aria-hidden="true" />
              </span>
              <div className="chat-header-text">
                <p className="chat-header-title">{activeGroup.name}</p>
                <span
                  className={
                    typingLabel
                      ? "chat-header-subtitle typing"
                      : "chat-header-subtitle"
                  }
                >
                  {typingLabel ||
                    (activeGroup.type === "OPEN"
                      ? "Открытая группа"
                      : "Закрытая группа") +
                      " · " +
                      (activeGroup.memberCount || 0) +
                      " участников"}
                </span>
              </div>
              <div className="chat-header-actions">
                <span
                  className={
                    "group-type-badge " +
                    (activeGroup.type === "OPEN" ? "open" : "closed")
                  }
                >
                  {activeGroup.type === "OPEN" ? "Открытая" : "Закрытая"}
                </span>
                <button
                  type="button"
                  className="header-action-btn"
                  onClick={() => setMembersModalVisible(true)}
                >
                  Участники
                  {activeGroup.memberCount
                    ? " (" + activeGroup.memberCount + ")"
                    : ""}
                </button>
              </div>
            </div>
          )}
          {!canChat && (
            <div className="chat-header-empty">
              <p>Выберите диалог, чтобы начать общение</p>
            </div>
          )}
        </div>

        <div className="messages" ref={messagesContainerRef}>
          {!canChat ? (
            <div className="chat-empty-state">
              <div className="chat-empty-icon">
                <i className="fa fa-comments" aria-hidden="true" />
              </div>
              <h3>Добро пожаловать в чат</h3>
              <p>
                Выберите контакт или группу в боковой панели, чтобы начать
                переписку.
              </p>
            </div>
          ) : (
          <ul>
            {messages.map((msg, index) => {
              const normalized = normalizeMessage(msg);
              const isOwn =
                String(normalized.senderId) === String(currentUser.id);
              const messageKey = normalized.id || "local-" + index;
              const highlight =
                normalized.id &&
                highlightedMessageId &&
                String(normalized.id) === String(highlightedMessageId);
              const nextMsg = messages[index + 1];
              const nextNormalized = nextMsg
                ? normalizeMessage(nextMsg)
                : null;
              const tightBelow =
                nextNormalized &&
                String(nextNormalized.senderId) ===
                  String(normalized.senderId);
              return (
              <li
                key={messageKey}
                id={
                  normalized.id
                    ? "chat-message-" + String(normalized.id)
                    : undefined
                }
                className={
                  (isOwn ? "sent" : "replies") +
                  (tightBelow ? " tight-below" : "") +
                  (highlight ? " message-highlight" : "")
                }
              >
                {!isGroupMode && !isOwn && activeContact && (
                    <UserAvatar
                      className="message-avatar"
                      src={activeContact.profilePicture}
                      alt={activeContact.name}
                    />
                  )}
                <div className="message-body">{renderMessageContent(normalized)}</div>
              </li>
              );
            })}
            <li className="messages-end" aria-hidden="true">
              <div ref={messagesEndRef} />
            </li>
          </ul>
          )}
        </div>

        {canChat && typingLabel && (
          <div className="typing-indicator" aria-live="polite">
            <span className="typing-indicator-dots">
              <span />
              <span />
              <span />
            </span>
            <span className="typing-indicator-text">{typingLabel}</span>
          </div>
        )}

        <div className="message-input">
          {replyToMessage ? (
            <div className="reply-compose-bar">
              <div className="reply-compose-bar-body">
                <span className="reply-compose-bar-label">Ответ</span>
                <strong>
                  {replyToMessage.senderName ||
                    (userById(replyToMessage.senderId) || {}).name ||
                    "Участник"}
                </strong>
                <span className="reply-compose-bar-text">
                  {replyToMessage.content || ""}
                </span>
              </div>
              <button
                type="button"
                className="reply-compose-bar-cancel"
                onClick={cancelReply}
                aria-label="Отменить ответ"
              >
                <i className="fa fa-times" aria-hidden="true" />
              </button>
            </div>
          ) : null}
          <div className="wrap">
            <input
              ref={fileInputRef}
              type="file"
              className="chat-file-input"
              onChange={handleFileSelected}
            />
            <button
              type="button"
              className="attach"
              disabled={!canChat || uploading}
              onClick={() =>
                fileInputRef.current && fileInputRef.current.click()
              }
            >
              <i className="fa fa-paperclip" aria-hidden="true" />
            </button>
            <input
              name="user_input"
              placeholder={
                uploading
                  ? "Загрузка файла..."
                  : replyToMessage
                  ? "Напишите ответ..."
                  : "Напишите сообщение..."
              }
              value={text}
              disabled={!canChat || uploading}
              onChange={handleTextChange}
              onPaste={handleComposerPaste}
              onKeyPress={(event) => {
                if (event.key === "Enter") {
                  sendMessage(text);
                  setText("");
                }
              }}
              onBlur={() => stopTyping()}
            />
            <button
              type="button"
              className="submit"
              disabled={!canChat || uploading}
              onClick={() => {
                sendMessage(text);
                setText("");
              }}
              aria-label="Отправить сообщение"
            >
              <i className="fa fa-paper-plane" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
    </div>
  );
};

export default Chat;
