import React, { useEffect, useState } from "react";
import { Form, Input, Button, notification } from "antd";
import {
  UserOutlined,
  LockOutlined,
  DingtalkOutlined,
} from "@ant-design/icons";
import { login, storeAuthTokens, storeUserLogin, hasAuthSession } from "../util/ApiUtil";
import "./Signin.css";

function getPostLoginPath() {
  let invite = "";
  try {
    invite = sessionStorage.getItem("pendingGroupInvite") || "";
  } catch (e) {
    invite = "";
  }
  if (!invite) {
    const params = new URLSearchParams(window.location.search);
    invite = params.get("join") || "";
    if (invite) {
      try {
        sessionStorage.setItem("pendingGroupInvite", invite);
      } catch (e) {
        /* ignore */
      }
    }
  }
  return invite ? "/?join=" + encodeURIComponent(invite) : "/";
}

const Signin = (props) => {
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(props.location.search);
    const inviteToken = params.get("join");
    if (inviteToken) {
      try {
        sessionStorage.setItem("pendingGroupInvite", inviteToken);
      } catch (e) {
        /* ignore */
      }
    }
    if (hasAuthSession()) {
      props.history.push(getPostLoginPath());
    }
  }, []);

  const onFinish = (values) => {
    setLoading(true);
    login(values)
      .then((response) => {
        storeAuthTokens(response);
        storeUserLogin(values.login);
        props.history.push(getPostLoginPath());
        setLoading(false);
      })
      .catch((error) => {
        if (error.status === 401) {
          notification.error({
            message: "Ошибка",
            description: "Неверный логин или пароль. Попробуйте ещё раз!",
          });
        } else {
          notification.error({
            message: "Ошибка",
            description:
              error.message || "Что-то пошло не так. Попробуйте ещё раз!",
          });
        }
        setLoading(false);
      });
  };

  return (
    <div className="login-container">
      <DingtalkOutlined style={{ fontSize: 50 }} />
      <Form
        name="normal_login"
        className="login-form"
        initialValues={{ remember: true }}
        onFinish={onFinish}
      >
        <Form.Item
          name="login"
          rules={[{ required: true, message: "Введите логин!" }]}
        >
          <Input
            size="large"
            prefix={<UserOutlined className="site-form-item-icon" />}
            placeholder="Логин"
          />
        </Form.Item>
        <Form.Item
          name="password"
          rules={[{ required: true, message: "Введите пароль!" }]}
        >
          <Input
            size="large"
            prefix={<LockOutlined className="site-form-item-icon" />}
            type="password"
            placeholder="Пароль"
          />
        </Form.Item>
        <Form.Item>
          <Button
            shape="round"
            size="large"
            htmlType="submit"
            className="login-form-button"
            loading={loading}
          >
            Войти
          </Button>
        </Form.Item>
      </Form>
    </div>
  );
};

export default Signin;
