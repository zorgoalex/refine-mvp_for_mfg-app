import { Tooltip } from '../../ui/tooltipDelay';
import React from 'react';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { DateBarsChart } from '../../components/analytics/DateBarsChart';
import { formatNumber } from '../../utils/numberFormat';
import {
  SOURCES_NOTE,
  type CardSourcesView,
  type DashboardSourcesView,
  type MonthBar,
  type OnecMoneyView,
  type StageRow,
} from './clientsAnalyticsSources';

const money = (value: number) => `${formatNumber(value, 0)} ₸`;
const date = (value: string | null) => (value ? dayjs(value).format('DD.MM.YYYY') : '—');
const percent = (share: number | null) => (share === null ? '—' : `${Math.round(share * 100)}%`);
const otherMoney = (rows: OnecMoneyView[]) => rows.map((row) => `${row.currency}: отгружено ${formatNumber(row.shipped, 0)}, получено ${formatNumber(row.received, 0)}`).join(' · ');
const balanceText = (balance: number) => (balance > 0 ? 'клиент должен по 1С' : balance < 0 ? 'аванс клиента по 1С' : 'расчёты закрыты');

function Stages({ stages }: { stages: StageRow[] }) {
  return (
    <ul className="pa-rows ca-rows">
      {stages.map((row) => (
        <li key={row.stage}>
          <span className="pa-rows__name">{row.label}</span>
          <span className="pa-rows__bar"><i data-tone={row.stage === 'done' ? 'c' : 'a'} style={{ width: `${row.share * 100}%` }} /></span>
          <b>{formatNumber(row.cards, 0)}</b>
          <span className="pa-rows__note">{percent(row.share)}</span>
        </li>
      ))}
    </ul>
  );
}

function Reasons({ reasons }: { reasons: Array<{ name: string; rounds: number; share: number }> }) {
  return (
    <ul className="pa-rows ca-rows">
      {reasons.map((row) => (
        <li key={row.name}>
          <span className="pa-rows__name">{row.name}</span>
          <span className="pa-rows__bar"><i data-tone="b" style={{ width: `${row.share * 100}%` }} /></span>
          <b>{formatNumber(row.rounds, 0)}</b>
          <span className="pa-rows__note">{percent(row.share)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Разделы дашборда «+Клиенты» по другим источникам: 1С, Базис-распил, «ЛДСП-работы», переделки. Раздел без права
 * (или у старого backend) не показывается. Цифры не складываются с заказами ERP.
 */
export function DashboardSourcesPanels({ view, grain, onOpenClient }: { view: DashboardSourcesView; grain: string; onOpenClient: (clientId: number) => void }) {
  const { onec, saw, ldsp, rework } = view;
  if (!onec && !saw && !ldsp && !rework) return null;
  return (
    <>
      <div className="ca-dash__group">
        <h3>Другие источники</h3>
        <span>{SOURCES_NOTE}</span>
      </div>

      {onec || saw ? (
        <div className="pa-dash__two">
          {onec ? (
            <section className="pa-panel">
              <header className="pa-panel__head"><h3>1С: отгрузки клиентам</h3><span>{grain} · проведённые реализации, ₸</span></header>
              <dl className="ca-card__facts ca-dash__facts">
                <div><dt>Связаны с 1С</dt><dd>{formatNumber(onec.linkedClients, 0)} кл. <small>{percent(onec.linkedShare)} базы</small></dd></div>
                <div><dt>Покупали за период</dt><dd>{formatNumber(onec.buyers, 0)} кл.</dd></div>
                <div><dt>Отгружено</dt><dd>{money(onec.main?.shipped ?? 0)}</dd></div>
                <div><dt>Получено</dt><dd>{money(onec.main?.received ?? 0)}{onec.main && onec.main.refunded > 0 ? <small> · возвраты {money(onec.main.refunded)}</small> : null}</dd></div>
              </dl>
              <DateBarsChart days={onec.days} formatValue={money} unit="реал." tone="d" ariaLabel="Отгрузки 1С" />
              {onec.other.length > 0 ? <div className="ca-dash__legend">Другие валюты: {otherMoney(onec.other)}.</div> : null}
            </section>
          ) : null}
          {saw ? (
            <section className="pa-panel">
              <header className="pa-panel__head"><h3>Базис-распил</h3><span>{grain} · заказы распила клиентов по дате заказа</span></header>
              <dl className="ca-card__facts ca-dash__facts">
                <div><dt>Заказов клиентов</dt><dd>{formatNumber(saw.orders, 0)}</dd></div>
                <div><dt>Клиентов</dt><dd>{formatNumber(saw.clients, 0)}</dd></div>
                <div><dt>Листов</dt><dd>{formatNumber(saw.sheets, 0)}</dd></div>
                <div><dt>Площадь деталей</dt><dd>{formatNumber(saw.area, 0)} м²</dd></div>
              </dl>
              <DateBarsChart days={saw.days} formatValue={(value) => `${formatNumber(value, 0)} зак.`} tone="b" ariaLabel="Заказы распила" />
              {saw.withoutClient > 0 ? (
                <div className="ca-dash__legend">
                  Всего за период {formatNumber(saw.allOrders, 0)}, из них без клиента — {formatNumber(saw.withoutClient, 0)}: заказ распила не привязан к заказу 1С или контрагент 1С не связан с клиентом.
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}

      {onec || saw ? (
        <div className="pa-dash__two">
          {onec ? (
            <section className="pa-panel">
              <header className="pa-panel__head"><h3>Крупнейшие по 1С</h3><span>по сумме реализаций периода</span></header>
              {onec.top.length === 0 ? <div className="pa-dash__state">за период реализаций нет</div> : (
                <table className="pa-debtors ca-table">
                  <thead><tr><th>Клиент</th><th>Реализаций</th><th>Последняя</th><th>Отгружено</th></tr></thead>
                  <tbody>
                    {onec.top.map((client) => (
                      <tr key={client.clientId}>
                        <td><a onClick={() => onOpenClient(client.clientId)}>{client.clientName}</a></td>
                        <td>{client.shipments}</td>
                        <td>{date(client.lastShipmentDate)}</td>
                        <td><b>{money(Number(client.shipped) || 0)}</b></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          ) : null}
          {saw ? (
            <section className="pa-panel">
              <header className="pa-panel__head"><h3>Чаще всех режут</h3><span>по числу заказов распила периода</span></header>
              {saw.top.length === 0 ? <div className="pa-dash__state">за период заказов распила у клиентов нет</div> : (
                <table className="pa-debtors ca-table">
                  <thead><tr><th>Клиент</th><th>Заказов</th><th>Последний</th><th>Листов</th></tr></thead>
                  <tbody>
                    {saw.top.map((client) => (
                      <tr key={client.clientId}>
                        <td><a onClick={() => onOpenClient(client.clientId)}>{client.clientName}</a></td>
                        <td>{client.orders}</td>
                        <td>{date(client.lastOrderDate)}</td>
                        <td><b>{formatNumber(client.sheets, 0)}</b></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          ) : null}
        </div>
      ) : null}

      {ldsp || rework ? (
        <div className="pa-dash__two">
          {ldsp ? (
            <section className="pa-panel">
              <header className="pa-panel__head"><h3>ЛДСП-работы</h3><span>заказы распила клиентов в работе на доске сейчас</span></header>
              <Stages stages={ldsp.stages} />
              <div className="ca-dash__legend">
                В работе — {formatNumber(ldsp.inWork, 0)}. Готово за период — {formatNumber(ldsp.done, 0)}
                {ldsp.averageDaysToDone !== null ? `, в среднем ${formatNumber(ldsp.averageDaysToDone, 1)} дн. от поступления заказа распила до «Готово»` : ''}.
              </div>
            </section>
          ) : null}
          {rework ? (
            <section className="pa-panel">
              <header className="pa-panel__head"><h3>Переделки</h3><span>круги «Переделка» заказов ERP, начатые за период</span></header>
              {rework.rounds === 0 ? <div className="pa-dash__state">за период переделок не было</div> : (
                <>
                  <dl className="ca-card__facts ca-dash__facts">
                    <div><dt>Переделок</dt><dd>{formatNumber(rework.rounds, 0)}</dd></div>
                    <div><dt>Заказов</dt><dd>{formatNumber(rework.orders, 0)}</dd></div>
                  </dl>
                  <Reasons reasons={rework.reasons} />
                </>
              )}
            </section>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function Months({ months, label, format }: { months: MonthBar[]; label: string; format: (month: MonthBar) => string }) {
  return (
    <div className="ca-months" role="img" aria-label={label}>
      {months.map((month) => (
        <Tooltip key={month.key} title={`${month.label} ${month.key.slice(0, 4)}: ${format(month)}`}>
          <div className="ca-months__col" data-empty={month.value === 0 ? 'true' : undefined}>
            <div className="ca-months__track"><i style={{ height: `${month.value > 0 ? Math.max(4, month.share * 100) : 0}%` }} /></div>
            <div className="ca-months__label">{month.label}</div>
            <div className="ca-months__count" />
            <div className="ca-months__year">{month.year ?? ''}</div>
          </div>
        </Tooltip>
      ))}
    </div>
  );
}

/** Факт «Последняя активность» для сетки фактов карточки: по всем источникам, которые видит пользователь. */
export function LastActivityFact({ view }: { view: CardSourcesView }) {
  if (!view.lastActivity) return null;
  return (
    <div>
      <dt>Последняя активность</dt>
      <dd>{date(view.lastActivity.date)}<small> · {view.lastActivity.source}</small></dd>
    </div>
  );
}

/** Разделы карточки клиента по другим источникам: 1С, Базис-распил, «ЛДСП-работы», переделки. */
export function CardSourcesSections({ view }: { view: CardSourcesView }) {
  const navigate = useNavigate();
  const { onec, saw, ldsp, rework } = view;
  return (
    <>
      {onec ? (
        <section className="ca-card__section">
          <h4>1С <span>проведённые документы контрагента · не складываются с заказами ERP</span></h4>
          {!onec.linked ? <div className="ca-card__muted">Клиент не связан с контрагентом 1С — данных 1С нет.</div> : (
            <>
              <dl className="ca-card__facts">
                <div><dt>Заказано в 1С</dt><dd>{money(onec.main?.ordered ?? 0)}<small> · {onec.documents.orders} зак.</small></dd></div>
                <div><dt>Отгружено</dt><dd>{money(onec.main?.shipped ?? 0)}<small> · {onec.documents.shipments} реал.</small></dd></div>
                <div><dt>Получено</dt><dd>{money(onec.main?.received ?? 0)}<small> · {onec.documents.receipts} пост.</small></dd></div>
                <div>
                  <dt>{onec.main && onec.main.balance < 0 ? 'Аванс по 1С' : 'Долг по 1С'}</dt>
                  <dd className={onec.main && onec.main.balance > 0 ? 'ca-card__bad' : undefined}>
                    {money(Math.abs(onec.main?.balance ?? 0))}<small> · {balanceText(onec.main?.balance ?? 0)}</small>
                  </dd>
                </div>
                {onec.main && onec.main.refunded > 0 ? <div><dt>Возвраты</dt><dd>{money(onec.main.refunded)}<small> · {onec.documents.refunds}</small></dd></div> : null}
                <div><dt>Первый документ</dt><dd>{date(onec.firstDate)}</dd></div>
                <div><dt>Последний документ</dt><dd>{date(onec.lastDate)}</dd></div>
              </dl>
              <Months
                months={onec.months}
                label="Отгрузки 1С по месяцам"
                format={(month) => `отгружено ${money(month.value)} · получено ${money(month.second)}`}
              />
              <div className="ca-dash__legend">
                Столбик — сумма реализаций месяца, ₸. Долг по 1С = отгружено − (получено − возвраты).
                {onec.other.length > 0 ? ` Другие валюты: ${otherMoney(onec.other)}.` : ''}
              </div>
            </>
          )}
        </section>
      ) : null}

      {saw ? (
        <section className="ca-card__section">
          <h4>Базис-распил <span>заказы распила через заказ 1С клиента</span></h4>
          {saw.orders === 0 ? <div className="ca-card__muted">Заказов распила нет (или они не привязаны к заказам 1С этого клиента).</div> : (
            <>
              <dl className="ca-card__facts">
                <div><dt>Заказов распила</dt><dd>{formatNumber(saw.orders, 0)}</dd></div>
                <div><dt>Листов</dt><dd>{formatNumber(saw.sheets, 0)}</dd></div>
                <div><dt>Площадь деталей</dt><dd>{formatNumber(saw.area, 1)} м²</dd></div>
                <div><dt>Последний</dt><dd>{date(saw.lastOrderDate)}<small> · первый {date(saw.firstOrderDate)}</small></dd></div>
              </dl>
              <Months months={saw.months} label="Заказы распила по месяцам" format={(month) => `${formatNumber(month.value, 0)} зак.`} />
              <table className="pa-debtors ca-table ca-card__table">
                <thead><tr><th>Заказ</th><th>Дата</th><th>ЛДСП-работы</th><th>Листов</th></tr></thead>
                <tbody>
                  {saw.latest.map((order) => (
                    <tr key={order.sawOrderId}>
                      <td><a onClick={() => navigate(`/bazis-saw-orders/show/${order.sawOrderId}`)}>{order.folderName}</a></td>
                      <td>{date(order.orderDate)}</td>
                      <td>{order.stage ?? <span className="ca-card__muted">—</span>}</td>
                      <td>{order.sheets === null ? '—' : formatNumber(order.sheets, 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {saw.orders > saw.latest.length ? <div className="ca-dash__legend">Показаны последние {saw.latest.length} из {saw.orders}.</div> : null}
            </>
          )}
        </section>
      ) : null}

      {ldsp && ldsp.stages.some((row) => row.cards > 0) ? (
        <section className="ca-card__section">
          <h4>ЛДСП-работы <span>где сейчас заказы распила клиента</span></h4>
          <Stages stages={ldsp.stages} />
          {ldsp.averageDaysToDone !== null ? <div className="ca-dash__legend">От поступления заказа распила до «Готово» в среднем {formatNumber(ldsp.averageDaysToDone, 1)} дн.</div> : null}
        </section>
      ) : null}

      {rework && rework.rounds > 0 ? (
        <section className="ca-card__section">
          <h4>Переделки <span>{rework.rounds} в {rework.orders} зак. · последняя {date(rework.lastStartedAt)}</span></h4>
          <Reasons reasons={rework.reasons} />
        </section>
      ) : null}
    </>
  );
}
