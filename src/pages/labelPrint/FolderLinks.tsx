import { Link } from 'react-router-dom';
import { Typography } from 'antd';
import type { LabelPrintEvent } from '../../api/labelPrintApi';
import { featureFlags } from '../../config/featureFlags';
import { can } from '../../utils/permissions';
import { folderLinks } from './labelPrintModel';

/** An order folder of the saw centre: a link to its saw order, and to its «Базис-раскрой» set when the folder is of the «БР» series. */
export function FolderLinks({ folder, event }: { folder: string | null; event: Pick<LabelPrintEvent, 'sawOrderId' | 'cutSet'> }) {
  if (!folder) return <>—</>;
  const { sawOrderId, cutSet } = folderLinks(event, { sawOrders: can('bazis_saw_orders.view'), cutSets: featureFlags.bazisCut && can('cut.view') });
  const name = <Typography.Text strong style={{ color: 'inherit' }}>{folder}</Typography.Text>;
  if (sawOrderId === null && cutSet === null) return <Typography.Text strong>{folder}</Typography.Text>;
  if (sawOrderId === null) return <Link to={`/bazis-cut/${cutSet!.cutSetId}`} title="Открыть набор «Базис-раскрой»">{name}</Link>;
  return (
    <span>
      <Link to={`/bazis-saw-orders/show/${sawOrderId}`} title="Открыть заказ Базис-распила">{name}</Link>
      {cutSet ? <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
        <Link to={`/bazis-cut/${cutSet.cutSetId}`} title="Открыть набор «Базис-раскрой»">{cutSet.name}</Link>
      </Typography.Text> : null}
    </span>
  );
}
