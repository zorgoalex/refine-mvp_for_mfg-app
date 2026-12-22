import { nameRule } from '../../utils/nameRules';
import { Edit, useForm } from "@refinedev/antd";
import {
  IResourceComponentsProps,
  useList,
  useCreate,
  useUpdate,
  useDelete,
} from "@refinedev/core";
import { ReferenceSortOrderFormItem } from "../../components/ReferenceSortOrder";
import { Form, Input, Checkbox, notification, Spin, Radio, Typography } from "antd";
import { ClientPhonesSection } from "./components/ClientPhonesSection";
import { ClientCounterpartyCard } from "./ClientCounterpartyCard";
import { ClientOnecContactsStatus } from "./ClientOnecContactsStatus";
import { deferredReloadNow } from "./clientOnecContactsModel";
import { canChooseCounterparty } from "./clientCounterpartyModel";
import { ContactsCard } from "../../components/contacts/ContactsCard";
import { CLIENT_CONTACTS } from "../../components/contacts/partyContactsSources";
import { can } from "../../utils/permissions";
import { ClientPhone } from "../../types/clients";
import { useState, useEffect, useCallback } from "react";
import { useClientMergeHistory } from "./useClientMergeHistory";
import { MergedClientBanner } from "./MergedClientBanner";
import { saveErrorDescription } from "./clientMergesModel";

export const ClientEdit: React.FC<IResourceComponentsProps> = () => {
  const { formProps, saveButtonProps, id } = useForm({
    resource: "clients",
    action: "edit",
    redirect: false,
  });

  const { history: mergeHistory } = useClientMergeHistory(Number(id) || null);
  const [phones, setPhones] = useState<ClientPhone[]>([]);
  const [deletedPhones, setDeletedPhones] = useState<number[]>([]);
  const [phonesLoaded, setPhonesLoaded] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  // A sync with 1C changes the contacts: the contacts block re-reads them; unsaved edits hold the sync back.
  const [contactsToken, setContactsToken] = useState(0);
  const [contactsDirty, setContactsDirty] = useState(false);
  const [onecSyncBusy, setOnecSyncBusy] = useState(false);
  const [counterpartyBusy, setCounterpartyBusy] = useState(false);
  const contactsChanged = useCallback(() => setContactsToken((token) => token + 1), []);
  // The contacts of a new counterparty arrive a little later: read again then — but never over unsaved edits.
  const [reloadPending, setReloadPending] = useState(false);
  const contactsSettle = useCallback(() => setReloadPending(true), []);
  useEffect(() => {
    if (!deferredReloadNow(reloadPending, contactsDirty, onecSyncBusy || counterpartyBusy)) return;
    setReloadPending(false);
    contactsChanged();
  }, [reloadPending, contactsDirty, onecSyncBusy, counterpartyBusy, contactsChanged]);

  // Fetch client phones
  const { data: phonesData, isLoading: phonesLoading, refetch: refetchPhones } = useList<ClientPhone>({
    resource: "client_phones",
    filters: [
      {
        field: "client_id",
        operator: "eq",
        value: id,
      },
    ],
    pagination: { pageSize: 100 },
    queryOptions: {
      enabled: !!id,
    },
  });

  // Load phones when data is fetched
  useEffect(() => {
    if (phonesData?.data && !phonesLoaded) {
      setPhones(
        phonesData.data.map((p) => ({
          ...p,
          temp_id: p.phone_id || Date.now() + Math.random(),
        }))
      );
      setPhonesLoaded(true);
    }
  }, [phonesData, phonesLoaded]);

  // Mutations for phones
  const { mutateAsync: createPhone } = useCreate();
  const { mutateAsync: updateClient } = useUpdate();
  const { mutateAsync: updatePhone } = useUpdate();
  const { mutateAsync: deletePhone } = useDelete();

  // Save phones (called after main form save)
  const savePhones = useCallback(async (clientId: number) => {
    for (const phoneId of deletedPhones) {
      await deletePhone({
        resource: "client_phones",
        id: phoneId,
        // The client of this form: the backend refuses the delete when the phone lives at another client now.
        meta: { idColumnName: "phone_id", clientId },
      });
    }

    for (const phone of phones) {
      const phonePayload = {
        client_id: clientId,
        phone_number: phone.phone_number,
        phone_type: phone.phone_type,
        is_primary: phone.is_primary,
        ref_key_1c: phone.ref_key_1c ?? null,
      };

      if (phone.phone_id) {
        await updatePhone({
          resource: "client_phones",
          id: phone.phone_id,
          values: phonePayload,
          meta: { idColumnName: "phone_id" },
        });
      } else {
        await createPhone({
          resource: "client_phones",
          values: phonePayload,
        });
      }
    }

    setDeletedPhones([]);
    await refetchPhones();
  }, [phones, deletedPhones, createPhone, updatePhone, deletePhone, refetchPhones]);

  const handleFinish = async (values: any) => {
    if (!id) return;

    setIsSaving(true);
    try {
      await updateClient({
        resource: "clients",
        id,
        values,
        meta: { idColumnName: "client_id" },
        successNotification: false,
      });
      await savePhones(Number(id));
      notification.success({
        message: "Клиент сохранён",
      });
      window.location.href = `${window.location.origin}/clients/show/${id}`;
    } catch (error: any) {
      notification.error({
        message: "Ошибка сохранения клиента или телефонов",
        description: saveErrorDescription(error?.message),
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Edit
      saveButtonProps={{
        ...saveButtonProps,
        loading: isSaving || saveButtonProps.loading,
        disabled: isSaving || saveButtonProps.disabled,
      }}
    >
      <MergedClientBanner history={mergeHistory} clientId={Number(id) || null} />
      <Form {...formProps} layout="vertical" onFinish={handleFinish}>
        <Form.Item
          label="Название клиента"
          name="client_name"
          rules={[...([
            {
              required: true,
              message: "Введите название клиента",
            },
          ]), nameRule("client_name")]}
        >
          <Input />
        </Form.Item>
        <Form.Item
          label="Тип лица"
          name="person_type"
          rules={[{ required: true, message: "Выберите тип лица" }]}
        >
          <Radio.Group>
            <Radio value="individual">Физическое лицо</Radio>
            <Radio value="legal">Юридическое лицо</Radio>
          </Radio.Group>
        </Form.Item>
        <Form.Item label="Примечание" name="notes">
          <Input.TextArea rows={4} />
        </Form.Item>
        <Form.Item label="Активен" name="is_active" valuePropName="checked">
          <Checkbox>Активен</Checkbox>
        </Form.Item>
        <ReferenceSortOrderFormItem />
      </Form>

      {/* «Контакты» клиента — один блок: телефоны (сохраняются вместе с формой) и email/Telegram (своя кнопка сохранения). */}
      <Typography.Title level={5} style={{ marginTop: 16 }}>Контакты</Typography.Title>
      {phonesLoading ? (
        <Spin style={{ display: "block", marginTop: 16 }} />
      ) : (
        <ClientPhonesSection
          phones={phones}
          onPhonesChange={setPhones}
          onDeletedPhonesChange={setDeletedPhones}
          deletedPhones={deletedPhones}
        />
      )}
      <div style={{ marginTop: 12 }}>
        <ContactsCard ownerId={Number(id) || null} editable={can("clients.update")} source={CLIENT_CONTACTS} reloadToken={contactsToken}
          onDirtyChange={setContactsDirty} locked={onecSyncBusy || counterpartyBusy} />
        <div style={{ marginTop: 8 }}>
          <ClientOnecContactsStatus clientId={Number(id) || null} canSync={canChooseCounterparty(can)} contactsDirty={contactsDirty}
            onContactsChanged={contactsChanged} onBusyChange={setOnecSyncBusy} reloadToken={contactsToken} />
        </div>
      </div>
      {/* Сопоставление с контрагентом 1С — отдельной командой, вне формы клиента. */}
      <div style={{ marginTop: 12 }}>
        <ClientCounterpartyCard clientId={Number(id) || null} editable={can("clients.update")} canChoose={canChooseCounterparty(can)}
          canWriteToOnec={can("clients.view") && can("clients.update") && can("onec.write.request")}
          onContactsChanged={contactsChanged} onContactsSettle={contactsSettle} contactsDirty={contactsDirty} onBusyChange={setCounterpartyBusy} />
      </div>
    </Edit>
  );
};
