// Импорт PDF Базиса, шаг «Проверка»: Базис-проект, конструктор и изделие сопоставляются до завершения импорта.
import React from 'react';
import { Alert, Button, Card, Checkbox, Input, Select, Space, Tag, Typography } from 'antd';
import type { SelectProps } from 'antd';
import type { BazisProjectResolution, EmployeeOption } from '../utils/bazisProjectMatch';

const { Text } = Typography;

export interface PdfBazisMatchPanelProps {
  resolutions: BazisProjectResolution[];
  /** номер Базис-проекта не найден в PDF — его можно ввести */
  numberFromPdf: boolean;
  manualNumber: string;
  onManualNumberChange: (value: string) => void;
  /** номера, которые пользователь не связывает и не создаёт */
  skipped: ReadonlySet<string>;
  onSkippedChange: (number: string, skipped: boolean) => void;
  /** клиент заказа выбран (или заказ сохранён): без него Базис-проект не создать и не связать */
  hasClient: boolean;
  /** список клиентов (как в шапке заказа) — выбрать клиента нового заказа прямо здесь */
  clientSelectProps: SelectProps;
  onClientChange: (clientId: number | null) => void;
  /** право создавать Базис-проекты (doweling.create) */
  canCreate: boolean;
  /** право привязывать Базис-проекты к заказу (doweling.update) */
  canLink: boolean;
  /** заказ ещё не сохранён: новый Базис-проект привяжется сохранением — тоже нужно право привязки */
  newOrder: boolean;
  lookupFailed: boolean;
  /** создания без ответа: при импорте повторяются обязательно */
  pendingNumbers: string[];
  /** что мешает импорту (пока есть — «Импортировать» недоступна) */
  blockers: string[];
  loading: boolean;
  designerText: string | null;
  designerMatched: boolean;
  employees: EmployeeOption[];
  designEngineerId: number | null;
  onDesignEngineerChange: (id: number | null) => void;
  products: string[];
  rowsWithoutProduct: number;
  productFill: string;
  onProductFillChange: (value: string) => void;
}

export const PdfBazisMatchPanel: React.FC<PdfBazisMatchPanelProps> = ({
  resolutions,
  numberFromPdf,
  manualNumber,
  onManualNumberChange,
  skipped,
  onSkippedChange,
  hasClient,
  clientSelectProps,
  onClientChange,
  canCreate,
  canLink,
  newOrder,
  lookupFailed,
  pendingNumbers,
  blockers,
  loading,
  designerText,
  designerMatched,
  employees,
  designEngineerId,
  onDesignEngineerChange,
  products,
  rowsWithoutProduct,
  productFill,
  onProductFillChange,
}) => {
  // клиент найденного Базис-проекта — его можно сразу поставить клиентом нового заказа
  const suggestedClient = (() => {
    const ids = [...new Set(resolutions
      .filter((item) => item.action === 'link' && item.card?.clientId != null)
      .map((item) => item.card!.clientId as number))];
    if (ids.length !== 1) return null;
    const option = (clientSelectProps.options ?? []).find((item) => Number(item.value) === ids[0]);
    return option ? { id: ids[0], label: String(option.label ?? '') } : null;
  })();
  const mayCreate = canCreate && (canLink || !newOrder);
  const creating = mayCreate && resolutions.some((item) => item.action === 'create' && !skipped.has(item.number));

  return (
    <Card size="small" title="Базис-проект" className="pdf-bazis-match" style={{ marginBottom: 12 }} loading={loading}>
      <Space direction="vertical" style={{ width: '100%' }} size={8}>
        {!numberFromPdf ? (
          <Space wrap align="center">
            <Text type="secondary">Номер Базис-проекта в PDF не найден.</Text>
            <Input
              aria-label="Номер Базис-проекта"
              placeholder="Номер, например 1762 (необязательно)"
              value={manualNumber}
              onChange={(event) => onManualNumberChange(event.target.value)}
              style={{ width: 260 }}
              allowClear
            />
          </Space>
        ) : null}

        {resolutions.map((item) => {
          const key = item.number;
          if (item.action === 'linked') {
            return <Text key={key}><Tag color="green">связан</Tag>Базис-проект «{item.number}» уже связан с заказом</Text>;
          }
          if (item.action === 'otherClient') {
            return (
              <Alert
                key={key}
                type="warning"
                showIcon
                message={`Базис-проект «${item.number}» есть у другого клиента — с этим заказом он не связывается. Номер останется в деталях; связать или исправить — вручную.`}
              />
            );
          }
          if (item.action === 'create' && !mayCreate) {
            return <Text key={key} type="secondary">Базис-проекта «{item.number}» нет, а права создавать и привязывать Базис-проекты у вас нет — номер останется в деталях.</Text>;
          }
          if (item.action === 'link' && !canLink) {
            return <Text key={key} type="secondary">Базис-проект «{item.number}» есть, но права привязывать Базис-проекты у вас нет — номер останется в деталях.</Text>;
          }
          const label = item.action === 'link'
            ? <>Связать с Базис-проектом «{item.number}»{item.card?.designEngineer ? <Text type="secondary"> (в нём конструктор {item.card.designEngineer})</Text> : null}</>
            : <>Создать Базис-проект «{item.number}» и связать с заказом</>;
          return (
            <Checkbox
              key={key}
              checked={hasClient && !skipped.has(key)}
              disabled={!hasClient}
              onChange={(event) => onSkippedChange(key, !event.target.checked)}
            >
              {label}
            </Checkbox>
          );
        })}

        {pendingNumbers.length ? (
          <Alert
            type="warning"
            showIcon
            message={`Базис-проект ${pendingNumbers.map((number) => `«${number}»`).join(', ')}: ответ сервера на создание не пришёл — «Импортировать» повторит ту же команду (второй Базис-проект с этим номером не появится).`}
          />
        ) : null}
        {lookupFailed ? <Alert type="error" showIcon message="Не удалось проверить Базис-проекты — обновите окно или снимите отметки." /> : null}
        {blockers.map((blocker) => <Alert key={blocker} type="warning" showIcon message={blocker} />)}

        {!hasClient && resolutions.some((item) => item.action === 'link' || item.action === 'create') ? (
          <Space direction="vertical" size={4} style={{ width: '100%' }}>
            <Space wrap align="center">
              <Text>Клиент заказа</Text>
              <Select
                {...clientSelectProps}
                aria-label="Клиент заказа"
                placeholder="Выберите клиента"
                style={{ width: 300 }}
                showSearch
                filterOption={(input, option) =>
                  String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
                value={undefined}
                onChange={(value) => onClientChange(value == null ? null : Number(value))}
              />
              {suggestedClient ? (
                <Button size="small" onClick={() => onClientChange(suggestedClient.id)}>
                  Взять клиента Базис-проекта: {suggestedClient.label}
                </Button>
              ) : null}
            </Space>
            <Text type="secondary">
              Базис-проект привязывается только к заказам своего клиента, поэтому сначала нужен клиент заказа — он же появится в шапке заказа.
            </Text>
          </Space>
        ) : null}

        {creating ? (
          <Space wrap align="center">
            <Text>Конструктор</Text>
            <Select
              aria-label="Конструктор Базис-проекта"
              showSearch
              optionFilterProp="label"
              placeholder="Выберите конструктора"
              style={{ width: 260 }}
              value={designEngineerId ?? undefined}
              options={employees.map((employee) => ({ value: employee.id, label: employee.name }))}
              onChange={(value) => onDesignEngineerChange(typeof value === 'number' ? value : null)}
              status={designEngineerId == null ? 'warning' : undefined}
            />
            {designerText ? (
              <Text type={designerMatched ? 'secondary' : 'warning'}>
                в PDF: «{designerText}»{designerMatched ? '' : ' — не найден среди сотрудников, выберите'}
              </Text>
            ) : <Text type="warning">в PDF конструктор не указан — выберите</Text>}
          </Space>
        ) : null}

        <Space wrap align="center">
          <Text>Изделие</Text>
          {products.length ? products.map((product) => <Tag key={product}>{product}</Tag>) : <Text type="secondary">в PDF не указано</Text>}
          {rowsWithoutProduct > 0 ? (
            <Input
              aria-label="Изделие для строк без изделия"
              placeholder={`Изделие для ${rowsWithoutProduct} строк без изделия (необязательно)`}
              value={productFill}
              onChange={(event) => onProductFillChange(event.target.value)}
              style={{ width: 320 }}
              allowClear
            />
          ) : null}
        </Space>
      </Space>
    </Card>
  );
};
