import React, { useEffect } from "react";
import { Card, Avatar, Button, Descriptions, Tag } from "antd";
import { useRecoilState } from "recoil";
import { loggedInUser } from "../atom/globalState";
import { LogoutOutlined, MessageOutlined } from "@ant-design/icons";
import {
  getCurrentUser,
  clearAuthTokens,
  hasAuthSession,
  resolveUserLogin,
  storeUserLogin,
  userDisplayName,
  userLoginLabel,
} from "../util/ApiUtil";
import { getUserAvatarUrl, handleAvatarError } from "../util/userAvatar";
import "./Profile.css";

const { Meta } = Card;

const ROLE_LABELS = {
  USER: "Пользователь",
  STAFF: "Сотрудник",
  ADMIN: "Администратор",
};

const DEVICE_LABELS = {
  PC: "ПК",
  TABLET: "Планшет",
};

function formatRole(roles) {
  if (roles == null || roles === "") return "";
  const list = Array.isArray(roles) ? roles : [roles];
  return list
    .map((role) => ROLE_LABELS[role] || String(role))
    .filter(Boolean)
    .join(", ");
}

function formatValue(value) {
  if (value == null) return "";
  const text = String(value).trim();
  return text;
}

const Profile = (props) => {
  const [currentUser, setLoggedInUser] = useRecoilState(loggedInUser);
  useEffect(() => {
    if (!hasAuthSession()) {
      props.history.push("/login");
      return;
    }
    loadCurrentUser();
  }, []);

  const loadCurrentUser = () => {
    getCurrentUser()
      .then((response) => {
        const login = resolveUserLogin(response);
        if (login) {
          storeUserLogin(login);
        }
        setLoggedInUser({
          ...response,
          login: login || response.login,
          username: login || response.username || response.login,
        });
      })
      .catch((error) => {
        console.log(error);
        clearAuthTokens();
        props.history.push("/login");
      });
  };

  const logout = () => {
    clearAuthTokens();
    props.history.push("/login");
  };

  const displayName = userDisplayName(currentUser) || "—";
  const loginForHeader = userLoginLabel(currentUser);
  const loginForDetails = resolveUserLogin(currentUser);
  const organization = formatValue(currentUser && currentUser.organization);
  const telephone = formatValue(currentUser && currentUser.telephone);
  const telegram = formatValue(currentUser && currentUser.telegram);
  const area = formatValue(
    currentUser && currentUser.area_of_responsibility
  );
  const roleLabel = formatRole(currentUser && currentUser.roles);
  const deviceLabel =
    DEVICE_LABELS[(currentUser && currentUser.device) || ""] ||
    formatValue(currentUser && currentUser.device);
  const userId =
    currentUser && currentUser.id != null ? String(currentUser.id) : "";
  const isBlocked = !!(currentUser && currentUser.is_blocked);

  const rows = [
    { label: "Логин", value: loginForDetails ? "@" + loginForDetails : "" },
    { label: "ID", value: userId },
    { label: "Организация", value: organization },
    { label: "Телефон", value: telephone },
    {
      label: "Telegram",
      value: telegram
        ? telegram.startsWith("@")
          ? telegram
          : "@" + telegram
        : "",
    },
    { label: "Зона ответственности", value: area },
    { label: "Роль", value: roleLabel },
    { label: "Устройство", value: deviceLabel },
  ].filter((row) => row.value);

  return (
    <div className="profile-container">
      <Card
        className="profile-card"
        style={{ width: 480, border: "1px solid #e1e0e0" }}
        actions={[
          <MessageOutlined
            key="chat"
            onClick={() => props.history.push("/chat")}
          />,
          <LogoutOutlined key="logout" onClick={logout} />,
        ]}
      >
        <Meta
          avatar={
            <Avatar
              src={getUserAvatarUrl(currentUser && currentUser.profilePicture)}
              className="user-avatar-circle"
              onError={handleAvatarError}
              onClick={() => props.history.push("/chat")}
            />
          }
          title={
            <div className="profile-meta-text">
              <div className="profile-name">{displayName}</div>
              {loginForHeader ? (
                <div className="profile-login">@{loginForHeader}</div>
              ) : null}
              {isBlocked ? (
                <Tag color="error" className="profile-blocked-tag">
                  Заблокирован
                </Tag>
              ) : (
                <Tag color="success" className="profile-status-tag">
                  Активен
                </Tag>
              )}
            </div>
          }
        />
        {rows.length > 0 && (
          <Descriptions
            className="profile-details"
            column={1}
            size="small"
            bordered
          >
            {rows.map((row) => (
              <Descriptions.Item key={row.label} label={row.label}>
                {row.value}
              </Descriptions.Item>
            ))}
          </Descriptions>
        )}
      </Card>
      <Button
        type="primary"
        shape="round"
        size="large"
        icon={<MessageOutlined />}
        className="open-chat-button"
        onClick={() => props.history.push("/chat")}
      >
        Открыть чат
      </Button>
    </div>
  );
};

export default Profile;
