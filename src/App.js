import React, { useEffect } from "react";
import { BrowserRouter, Route, Switch, useHistory } from "react-router-dom";
import { ConfigProvider } from "antd";
import ruRU from "antd/es/locale/ru_RU";
import Signin from "./signin/Signin";
import Profile from "./profile/Profile";
import Chat from "./chat/Chat";
import {
  hasAuthSession,
  startAuthTokenWatch,
  stopAuthTokenWatch,
} from "./util/ApiUtil";
import "./App.css";

export const AppContext = React.createContext();

function AuthTokenWatch() {
  const history = useHistory();

  useEffect(() => {
    if (hasAuthSession()) {
      startAuthTokenWatch();
    }

    const onExpired = () => {
      if (history.location.pathname !== "/login") {
        history.replace("/login");
      }
    };

    window.addEventListener("auth-session-expired", onExpired);
    return () => {
      window.removeEventListener("auth-session-expired", onExpired);
      stopAuthTokenWatch();
    };
  }, [history]);

  return null;
}

const App = () => {
  return (
    <ConfigProvider locale={ruRU}>
      <div className="App">
        <BrowserRouter>
          <AuthTokenWatch />
          <Switch>
            <Route exact path="/" render={(props) => <Chat {...props} />} />
            <Route
              exact
              path="/login"
              render={(props) => <Signin {...props} />}
            />
            <Route exact path="/chat" render={(props) => <Chat {...props} />} />
            <Route
              exact
              path="/profile"
              render={(props) => <Profile {...props} />}
            />
          </Switch>
        </BrowserRouter>
      </div>
    </ConfigProvider>
  );
};

export default App;
