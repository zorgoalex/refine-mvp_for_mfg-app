import { Table } from '../../ui/tooltipDelay';
import { useState } from "react";
import { useShow, useList, IResourceComponentsProps } from "@refinedev/core";
import { Show, TextField, DateField } from "@refinedev/antd";
import { Typography, Badge, Row, Col, Divider, Tag, Space, Tabs, Button } from "antd";
import { ArrowLeftOutlined, PhoneOutlined, StarFilled } from "@ant-design/icons";
import { useBackToOrigin } from "../../utils/backToOrigin";
import { ClientPhone, PhoneType, PHONE_TYPE_LABELS } from "../../types/clients";
import { DISPLAY_DATE_TIME_SECONDS_FORMAT } from "../../utils/dateFormat";
import { ReferenceSortOrderShow } from "../../components/ReferenceSortOrder";
import { useCurrentRecordTabTitle } from "../../utils/recordTitle";
import { CLIENT_PERSON_TYPE_LABELS, ClientPersonType } from "../../types/clients";
import { ContactsCard } from "../../components/contacts/ContactsCard";
import { CLIENT_CONTACTS } from "../../components/contacts/partyContactsSources";
import { ClientCounterpartyCard } from "./ClientCounterpartyCard";
import { ClientOnecContactsStatus } from "./ClientOnecContactsStatus";
import { ClientOrdersTab } from "./ClientOrdersTab";
import { ClientOnecDocumentsTab } from "./ClientOnecDocumentsTab";
import { ClientPaymentsTab } from "./ClientPaymentsTab";
import { canSeeClientPayments } from "./clientPaymentsModel";
import { canSeeClientOnecDocuments } from "./clientOnecDocumentsModel";
import { ClientSawOrdersTab, clientSawTabLabel, useClientSawOrders } from "./ClientSawOrdersTab";
import { canSeeClientSawOrders } from "./clientSawOrdersModel";
import { can } from "../../utils/permissions";
import { useClientMergeHistory } from "./useClientMergeHistory";
import { MergedClientBanner } from "./MergedClientBanner";
import { ClientMergesBlock } from "./ClientMergesBlock";

const { Title, Text } = Typography;

export const ClientShow: React.FC<IResourceComponentsProps> = () => {
  const { origin: backOrigin, goBack: goBackToOrigin } = useBackToOrigin();
  const { queryResult } = useShow({
    meta: { idColumnName: "client_id" },
  });
  const { data, isLoading } = queryResult;

  const record = data?.data;

  useCurrentRecordTabTitle(record);

  // Fetch client phones
  const { data: phonesData, isLoading: phonesLoading, refetch: refetchPhones } = useList<ClientPhone>({
    resource: "client_phones",
    filters: [
      {
        field: "client_id",
        operator: "eq",
        value: record?.client_id,
      },
    ],
    pagination: { pageSize: 100 },
    queryOptions: {
      enabled: !!record?.client_id,
    },
  });

  const phones = phonesData?.data || [];

  const phoneColumns = [
    {
      title: "Телефон",
      dataIndex: "phone_number",
      key: "phone_number",
      render: (value: string, record: ClientPhone) => (
        <Space>
          <PhoneOutlined />
          <Text>{value}</Text>
          {record.is_primary && (
            <Tag color="gold" icon={<StarFilled />}>
              Основной
            </Tag>
          )}
        </Space>
      ),
    },
    {
      title: "Тип",
      dataIndex: "phone_type",
      key: "phone_type",
      render: (value: PhoneType) => PHONE_TYPE_LABELS[value] || value,
    },
  ];

  const clientId = Number(record?.client_id) || null;
  const { history: mergeHistory, reload: reloadMerges } = useClientMergeHistory(clientId);
  // An undo of a merge changes the client, its phones, contacts, 1C link and orders: everything on the card is read again
  // (the tabs are remounted, so their own loaded state goes too).
  const [refreshKey, setRefreshKey] = useState(0);
  // «Заказы Базис-распила»: загрузка здесь, чтобы выключенный раздел прятал вкладку (clientSawOrdersModel).
  const sawOrders = useClientSawOrders(clientId, canSeeClientSawOrders(can), refreshKey);
  const reloadAfterMerge = () => {
    reloadMerges();
    void queryResult.refetch();
    void refetchPhones();
    setRefreshKey((key) => key + 1);
  };
  // «Основное» — сведения, контакты и сопоставление с 1С; «Заказы» — заказы клиента и итог по ним; «Платежи» — платежи по ним;
  // «Документы 1С» — отдельная вкладка сопоставленного контрагента со своим итогом (итоги не складываются).
  const main = (
    <>
      <MergedClientBanner history={mergeHistory} clientId={clientId} />
      <Title level={5}>Основная информация</Title>
      <Row gutter={[16, 16]}>
        <Col span={8}>
          <Title level={5}>ID</Title>
          <TextField value={record?.client_id} />
        </Col>
        <Col span={8}>
          <Title level={5}>Имя клиента</Title>
          <TextField value={record?.client_name} />
        </Col>
        <Col span={8}>
          <Title level={5}>Активен</Title>
          <Badge
            status={record?.is_active ? "success" : "default"}
            text={record?.is_active ? "Активен" : "Неактивен"}
          />
        </Col>
        <Col span={8}>
          <Title level={5}>Тип лица</Title>
          <Text>
            {CLIENT_PERSON_TYPE_LABELS[record?.person_type as ClientPersonType] || "Физическое лицо"}
          </Text>
        </Col>
      </Row>

      <Divider />

      {/* «Контакты»: телефоны и ниже email/Telegram */}
      <Title level={5}>Контакты: телефоны</Title>
      <Table
        dataSource={phones}
        columns={phoneColumns}
        rowKey="phone_id"
        size="small"
        pagination={false}
        loading={phonesLoading}
        locale={{ emptyText: "Нет телефонов" }}
        style={{ marginBottom: 16 }}
      />
      <ContactsCard ownerId={Number(record?.client_id) || null} editable={false} source={CLIENT_CONTACTS} />
      <div style={{ marginTop: 8 }}>
        <ClientOnecContactsStatus clientId={Number(record?.client_id) || null} />
      </div>

      <Divider />

      <Row gutter={[16, 16]}>
        <Col span={24}>
          <Title level={5}>Примечание</Title>
          <TextField value={record?.notes || "-"} />
        </Col>
      </Row>

      <Divider />

      <ClientCounterpartyCard clientId={Number(record?.client_id) || null} editable={false} />

      <Divider />

      <Row gutter={[16, 16]}>
        <Col span={8}>
          <Title level={5}>Создан</Title>
          <TextField value={record?.created_by || "-"} />
        </Col>
        <Col span={8}>
          <Title level={5}>Изменён</Title>
          <TextField value={record?.edited_by || "-"} />
        </Col>
      </Row>

      <Divider />

      <Row gutter={[16, 16]}>
        <Col span={8}>
          <Title level={5}>Создано</Title>
          <DateField value={record?.created_at} format={DISPLAY_DATE_TIME_SECONDS_FORMAT} />
        </Col>
        <Col span={8}>
          <Title level={5}>Обновлено</Title>
          <DateField value={record?.updated_at} format={DISPLAY_DATE_TIME_SECONDS_FORMAT} />
        </Col>
      </Row>
      <Divider />
      <Row gutter={[16, 16]}><Col span={8}><ReferenceSortOrderShow value={record?.sort_order} /></Col></Row>
      <Divider />
      <ClientMergesBlock history={mergeHistory} onChanged={reloadAfterMerge} />
    </>
  );
  return (
    <Show isLoading={isLoading} title="Просмотр Клиента">
      {/* opened from an order (or another card): the arrow returns there; in the card body — NewLine hides the page header */}
      {backOrigin ? (
        <Button className="app-back-to-origin" type="text" icon={<ArrowLeftOutlined />} onClick={goBackToOrigin} title="Вернуться">
          {backOrigin.fromLabel ?? 'Назад'}
        </Button>
      ) : null}
      <Tabs
        key={refreshKey}
        defaultActiveKey="main"
        items={[
          { key: 'main', label: 'Основное', children: main },
          { key: 'orders', label: 'Заказы', children: <ClientOrdersTab clientId={clientId} /> },
          // «Платежи»: платежи по заказам клиента (условие показа — clientPaymentsModel, видимость — backend).
          ...(canSeeClientPayments(can)
            ? [{ key: 'payments', label: 'Платежи', children: <ClientPaymentsTab clientId={clientId} /> }]
            : []),
          // «Документы 1С»: условие показа и компонент — в файлах вкладки (clientOnecDocumentsModel, ClientOnecDocumentsTab).
          ...(canSeeClientOnecDocuments(can)
            ? [{ key: 'onec-documents', label: 'Документы 1С', children: <ClientOnecDocumentsTab clientId={clientId} /> }]
            : []),
          ...(sawOrders.load.status !== 'hidden'
            ? [{ key: 'saw-orders', label: clientSawTabLabel(sawOrders), children: <ClientSawOrdersTab orders={sawOrders} /> }]
            : []),
        ]}
      />
    </Show>
  );
};
