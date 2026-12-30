import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Collapse, Empty, Image, Input, message, Modal, Radio, Spin } from 'antd';
import { isApiError } from '../api/apiError';
import { messengerApi, type MessengerRecipient, type MessengerRecipients } from '../api/messengerApi';
import { erpLinkMarkdown } from '../pages/messenger/erpLinks';
import { useMessengerPanel } from '../stores/messengerPanelStore';
import type { ChatParcel } from '../stores/sendToChatStore';
import './sendToChatDialog.css';

const COMMENT_LENGTH = 2000;
const keyOf = ({ kind, id }: MessengerRecipient) => `${kind}:${id}`;

interface SendToChatDialogProps {
  parcel: ChatParcel;
  onClose: () => void;
}

/** A link to an ERP record or a picture of the page goes to a channel or a person of the chat, with a comment. */
export const SendToChatDialog: React.FC<SendToChatDialogProps> = ({ parcel: { label, link, picture }, onClose }) => {
  const openPost = useMessengerPanel((state) => state.openPost);
  const [recipients, setRecipients] = useState<MessengerRecipients | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [filter, setFilter] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let current = true;
    messengerApi.recipients().then(
      (answer) => { if (current) setRecipients(answer); },
      (error: unknown) => { if (current) setFailure(isApiError(error) ? error.message : 'Не удалось загрузить получателей'); },
    );
    return () => { current = false; };
  }, []);

  const pictureUrl = useMemo(() => (picture ? URL.createObjectURL(picture) : null), [picture]);
  useEffect(() => () => { if (pictureUrl) URL.revokeObjectURL(pictureUrl); }, [pictureUrl]);

  const people = useMemo(() => {
    const words = filter.trim().toLocaleLowerCase('ru');
    return (recipients?.people ?? []).filter(({ name }) => name.toLocaleLowerCase('ru').includes(words));
  }, [filter, recipients]);

  const send = async () => {
    const to = recipients && [...recipients.channels, ...recipients.recent, ...recipients.people].find((one) => keyOf(one) === chosen);
    if (!to) return;
    setSending(true);
    setFailure(null);
    try {
      const text = [comment.trim(), link ? erpLinkMarkdown(link) : ''].filter(Boolean).join('\n');
      const { postId } = await (picture ? messengerApi.sharePicture(to, text, picture) : messengerApi.share(to, text));
      message.success({
        content: (
          <>
            Отправлено: {to.name}
            <Button onClick={() => { message.destroy(postId); openPost(postId); }} size="small" type="link">Открыть чат</Button>
          </>
        ),
        key: postId,
        duration: 5,
      });
      onClose();
    } catch (error) {
      setFailure(isApiError(error) ? error.message : 'Не удалось отправить. Попробуйте ещё раз.');
      setSending(false);
    }
  };

  const options = (list: MessengerRecipient[]) => list.map((one) => (
    <Radio key={keyOf(one)} value={keyOf(one)}>{one.name}</Radio>
  ));
  const group = (title: string, list: MessengerRecipient[]) => (list.length > 0 ? (
    <div className="send-to-chat__group">
      <span className="send-to-chat__title">{title}</span>
      {options(list)}
    </div>
  ) : null);

  return (
    <Modal
      open
      cancelText="Отмена"
      confirmLoading={sending}
      okButtonProps={{ disabled: !chosen }}
      okText="Отправить"
      onCancel={onClose}
      onOk={() => { void send(); }}
      title={picture ? 'Скриншот страницы в чат' : 'Отправить в чат'}
      width={440}
      zIndex={1950}
    >
      <div className="send-to-chat">
        <strong>{label}</strong>
        {pictureUrl ? <Image alt="Скриншот страницы" className="send-to-chat__picture" preview={{ zIndex: 1960 }} src={pictureUrl} /> : null}
        <Input.TextArea
          aria-label="Комментарий"
          autoSize={{ minRows: 2, maxRows: 6 }}
          maxLength={COMMENT_LENGTH}
          onChange={(event) => setComment(event.target.value)}
          placeholder="Комментарий, если нужен"
          value={comment}
        />
        {failure ? <Alert message={failure} showIcon type="error" /> : null}
        {!recipients && !failure ? <Spin /> : null}
        {recipients ? (
          <Radio.Group className="send-to-chat__recipients" onChange={(event) => setChosen(event.target.value)} value={chosen}>
            {group('Каналы', recipients.channels)}
            {group('Недавние', recipients.recent)}
            {recipients.people.length > 0 ? (
              <Collapse ghost>
                <Collapse.Panel
                  header={`${recipients.recent.length > 0 ? 'Остальные сотрудники' : 'Сотрудники'} (${recipients.people.length})`}
                  key="people"
                >
                  <Input
                    allowClear
                    aria-label="Найти сотрудника"
                    onChange={(event) => setFilter(event.target.value)}
                    placeholder="Найти по имени"
                    value={filter}
                  />
                  <div className="send-to-chat__people">
                    {people.length > 0 ? options(people) : <Empty description="Никого не нашлось" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
                  </div>
                </Collapse.Panel>
              </Collapse>
            ) : null}
          </Radio.Group>
        ) : null}
      </div>
    </Modal>
  );
};

export default SendToChatDialog;
