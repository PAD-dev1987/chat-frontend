import { atom } from "recoil";

export const loggedInUser = atom({
  key: "loggedInUser",
  default: {},
  persistence_UNSTABLE: {
    type: "loggedInUser",
  },
});

export const chatActiveContact = atom({
  key: "chatActiveContact",
  default: null,
  persistence_UNSTABLE: {
    type: "chatActiveContact",
  },
});

export const chatActiveGroup = atom({
  key: "chatActiveGroup",
  default: null,
  persistence_UNSTABLE: {
    type: "chatActiveGroup",
  },
});

export const chatViewMode = atom({
  key: "chatViewMode",
  default: "direct",
  persistence_UNSTABLE: {
    type: "chatViewMode",
  },
});

export const chatMessages = atom({
  key: "chatMessages",
  default: [],
});
