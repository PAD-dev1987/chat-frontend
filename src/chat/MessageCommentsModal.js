import React, { useEffect, useRef, useState } from "react";
import { Modal, Input, Button, message as antdMessage } from "antd";
import { getMessageComments, editComment } from "../util/ApiUtil";

const sortComments = (list) =>
  [...(list || [])].sort((a, b) => {
    const ta = new Date(a && a.timestamp ? a.timestamp : 0).getTime();
    const tb = new Date(b && b.timestamp ? b.timestamp : 0).getTime();
    const safeA = Number.isFinite(ta) ? ta : 0;
    const safeB = Number.isFinite(tb) ? tb : 0;
    return safeA - safeB;
  });

const isPendingCommentId = (id) =>
  id != null && String(id).startsWith("pending-");

const isSameComment = (a, b) => {
  if (!a || !b) return false;
  if (a.id && b.id && String(a.id) === String(b.id)) return true;
  if (
    String(a.senderId) !== String(b.senderId) ||
    String(a.messageId) !== String(b.messageId) ||
    (a.content || "") !== (b.content || "")
  ) {
    return false;
  }
  if (isPendingCommentId(a.id) || isPendingCommentId(b.id)) {
    return true;
  }
  return (
    Math.abs(
      new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    ) < 15000
  );
};

const mergeComments = (serverList, localList) => {
  const merged = [...(serverList || [])];
  (localList || []).forEach((item) => {
    if (!item) return;
    const index = merged.findIndex((existing) => isSameComment(existing, item));
    if (index >= 0) {
      merged[index] = { ...merged[index], ...item };
    } else {
      merged.push(item);
    }
  });
  return sortComments(merged);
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

export function MessageCommentsModal({
  visible,
  message,
  groupId,
  currentUser,
  allUsers,
  wsConnected,
  incomingComment,
  incomingCommentRead,
  sendComment,
  onClose,
  onCommentCountChange,
}) {
  const [comments, setComments] = useState([]);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState(null);
  const [editDraft, setEditDraft] = useState("");
  const listRef = useRef(null);
  const reloadTimerRef = useRef(null);

  const userName = (userId) => {
    if (currentUser && String(currentUser.id) === String(userId)) {
      return currentUser.name || currentUser.login || currentUser.username || userId;
    }
    const user = (allUsers || []).find(
      (item) => String(item.id) === String(userId)
    );
    return user ? user.name : userId;
  };

  const applyCommentReadReceipt = (event) => {
    if (!event || !event.userId || !event.readAt) return;
    if (String(event.userId) === String(currentUser.id)) return;

    const readAt = new Date(event.readAt).getTime();
    setComments((prev) =>
      prev.map((comment) => {
        if (String(comment.senderId) !== String(currentUser.id)) {
          return comment;
        }
        const commentTime = new Date(comment.timestamp).getTime();
        if (commentTime > readAt) {
          return comment;
        }
        const readers = comment.readers || [];
        if (readers.some((reader) => String(reader.userId) === String(event.userId))) {
          return comment;
        }
        const nextReaders = [
          ...readers,
          { userId: event.userId, readAt: event.readAt },
        ];
        return {
          ...comment,
          readers: nextReaders,
          readCount: nextReaders.length,
          totalReaders: comment.totalReaders || nextReaders.length,
        };
      })
    );
  };

  const upsertComment = (comment) => {
    if (!comment) return;
    setComments((prev) => {
      let index = -1;
      if (comment.id) {
        index = prev.findIndex(
          (item) => String(item.id) === String(comment.id)
        );
      }
      if (index < 0) {
        index = prev.findIndex((item) => isSameComment(item, comment));
      }
      if (index >= 0) {
        const next = [...prev];
        next[index] = { ...next[index], ...comment };
        return sortComments(next);
      }
      const next = sortComments([...prev, comment]);
      if (onCommentCountChange && message && message.id) {
        onCommentCountChange(message.id, next.length);
      }
      return next;
    });
  };

  const loadComments = () => {
    if (!message || !message.id || !groupId || !currentUser || !currentUser.id) {
      return;
    }
    setLoading(true);
    getMessageComments(groupId, message.id, currentUser.id)
      .then((items) => {
        const list = items || [];
        setComments((prev) => {
          const merged = mergeComments(list, prev);
          if (onCommentCountChange && message && message.id) {
            onCommentCountChange(message.id, merged.length);
          }
          return merged;
        });
      })
      .catch(() => antdMessage.error("Не удалось загрузить комментарии"))
      .finally(() => setLoading(false));
  };

  const scheduleReload = () => {
    if (reloadTimerRef.current) {
      window.clearTimeout(reloadTimerRef.current);
    }
    reloadTimerRef.current = window.setTimeout(() => {
      reloadTimerRef.current = null;
      loadComments();
    }, 400);
  };

  useEffect(() => {
    if (!visible) {
      setText("");
      setComments([]);
      setEditingCommentId(null);
      setEditDraft("");
      if (reloadTimerRef.current) {
        window.clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
      return;
    }
    loadComments();
  }, [visible, message && message.id, groupId]);

  useEffect(() => {
    if (
      !visible ||
      !incomingComment ||
      !message ||
      String(incomingComment.messageId) !== String(message.id)
    ) {
      return;
    }
    upsertComment(incomingComment);
  }, [incomingComment, visible, message && message.id]);

  useEffect(() => {
    if (!visible || !incomingCommentRead || !message) {
      return;
    }
    if (String(incomingCommentRead.messageId) !== String(message.id)) {
      return;
    }
    applyCommentReadReceipt(incomingCommentRead);
  }, [incomingCommentRead, visible, message && message.id]);

  useEffect(() => {
    if (!visible || !listRef.current || comments.length === 0) {
      return;
    }
    const node = listRef.current;
    window.requestAnimationFrame(() => {
      node.scrollTop = node.scrollHeight;
    });
  }, [comments, visible]);

  const handleSend = () => {
    if (!text.trim() || !message || !message.id) {
      return;
    }
    if (!wsConnected) {
      antdMessage.warning("Ожидание соединения...");
      return;
    }
    setSending(true);
    const content = text.trim();
    const sent = sendComment(message.id, content);
    if (sent) {
      upsertComment({
        id: "pending-" + Date.now(),
        messageId: message.id,
        groupId,
        senderId: currentUser.id,
        senderName: currentUser.name,
        content,
        timestamp: new Date().toISOString(),
      });
      setText("");
      scheduleReload();
    } else {
      antdMessage.error("Не удалось отправить комментарий");
    }
    setSending(false);
  };

  const startEdit = (comment) => {
    setEditingCommentId(comment.id);
    setEditDraft(comment.content || "");
  };

  const cancelEdit = () => {
    setEditingCommentId(null);
    setEditDraft("");
  };

  const saveEdit = (comment) => {
    const content = editDraft.trim();
    if (
      !content ||
      !comment.id ||
      !message ||
      !message.id ||
      !groupId ||
      !currentUser ||
      !currentUser.id
    ) {
      return;
    }
    editComment(
      groupId,
      message.id,
      comment.id,
      currentUser.id,
      content
    )
      .then((updated) => {
        upsertComment(updated);
        cancelEdit();
      })
      .catch(() => antdMessage.error("Не удалось изменить комментарий"));
  };

  const preview =
    message &&
    (message.type === "FILE" || message.fileId
      ? message.fileName || message.content
      : message.content);

  return (
    <Modal
      title="Комментарии"
      visible={visible}
      onCancel={onClose}
      footer={null}
      width={520}
      destroyOnClose
      zIndex={3000}
      wrapClassName="message-comments-modal-wrap"
      getContainer={() => document.body}
    >
      {message && (
        <div className="comment-thread-preview">
          <strong>{message.senderName || "Сообщение"}</strong>
          <p>{preview}</p>
          {message.edited && (
            <span className="edited-label">
              изменено
              {message.editedAt
                ? " · " + formatEditedAt(message.editedAt)
                : ""}
            </span>
          )}
        </div>
      )}
      <div
        ref={listRef}
        className="comment-list-scroll"
      >
        {loading && comments.length === 0 ? (
          <div className="comment-list-empty">Загрузка...</div>
        ) : comments.length === 0 ? (
          <div className="comment-list-empty">Пока нет комментариев</div>
        ) : (
          <div className="comment-list" role="list">
            {comments.map((comment) => {
              const readLabel =
                String(comment.senderId) === String(currentUser.id)
                  ? formatReadersLabel(comment, userName)
                  : "";
              const isEditing = editingCommentId === comment.id;
              const canEdit =
                comment.id &&
                !isPendingCommentId(comment.id) &&
                String(comment.senderId) === String(currentUser.id);
              const rowKey = comment.id
                ? String(comment.id)
                : String(comment.senderId) +
                  "-" +
                  comment.timestamp +
                  "-" +
                  (comment.content || "");

              return (
                <div
                  key={rowKey}
                  className="comment-list-item"
                  role="listitem"
                >
                  <div className="comment-item-body">
                    <div className="comment-item-header">
                      <strong>{userName(comment.senderId)}</strong>
                      {canEdit && !isEditing && (
                        <button
                          type="button"
                          className="comment-edit-btn"
                          aria-label="Изменить комментарий"
                          onClick={() => startEdit(comment)}
                        >
                          <i className="fa fa-pencil" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    {isEditing ? (
                      <div className="comment-edit-form">
                        <Input.TextArea
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          autoSize={{ minRows: 2, maxRows: 5 }}
                        />
                        <div className="message-edit-actions">
                          <Button size="small" onClick={cancelEdit}>
                            Отмена
                          </Button>
                          <Button
                            size="small"
                            type="primary"
                            disabled={!editDraft.trim()}
                            onClick={() => saveEdit(comment)}
                          >
                            Сохранить
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="comment-item-text">
                          {comment.content || ""}
                        </p>
                        {comment.edited && (
                          <span
                            className="edited-label"
                            title={
                              comment.editedAt
                                ? "Изменено " + formatEditedAt(comment.editedAt)
                                : ""
                            }
                          >
                            изменено
                            {comment.editedAt
                              ? " · " + formatEditedAt(comment.editedAt)
                              : ""}
                          </span>
                        )}
                      </>
                    )}
                    {readLabel && (
                      <span className="read-receipt-label" title={readLabel}>
                        {readLabel}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="comment-input-row">
        <Input
          placeholder={
            wsConnected ? "Написать комментарий..." : "Подключение..."
          }
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPressEnter={handleSend}
          disabled={sending || !wsConnected}
        />
        <Button
          type="primary"
          onClick={handleSend}
          disabled={sending || !wsConnected || !text.trim()}
        >
          Отправить
        </Button>
      </div>
    </Modal>
  );
}
