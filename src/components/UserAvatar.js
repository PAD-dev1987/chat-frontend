import React from "react";
import { getUserAvatarUrl, handleAvatarError } from "../util/userAvatar";

export function UserAvatar({ src, className, alt = "", ...rest }) {
  return (
    <img
      src={getUserAvatarUrl(src)}
      className={className}
      alt={alt}
      onError={handleAvatarError}
      {...rest}
    />
  );
}
