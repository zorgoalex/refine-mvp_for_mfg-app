import { Table } from '../../ui/tooltipDelay';
import { IResourceComponentsProps, useNavigation } from "@refinedev/core";
import { ShowButton, EditButton } from "@refinedev/antd";
import { usePersistentTable as useTable } from "../../hooks/usePersistentTable";
import { useReferenceHeaderFilters } from "../../components/referenceFilters/useReferenceHeaderFilters";
import { ReferenceFilterBar } from "../../components/referenceFilters/ReferenceFilterBar";
import type { ReferenceFilterConfig } from "../../components/referenceFilters/referenceFilterModel";
import { Space, Badge } from "antd";
import { useHighlightRow } from "../../hooks/useHighlightRow";
import { LocalizedList } from "../../components/LocalizedList";

const FILM_VENDORS_FILTERS: ReferenceFilterConfig = {
  search: { field: "film_vendor_name", placeholder: "Поиск по названию" },
  activeField: true,
  fields: [{ kind: "text", field: "ref_key_1c", label: "Ключ 1С" }],
};

const FILM_VENDORS_HEADER_FILTERS = { resource: "film_vendors", fields: ["film_vendor_name"] };

export const FilmVendorList: React.FC<IResourceComponentsProps> = () => {
  const table = useTable({
    syncWithLocation: true,
    sorters: {
      initial: [{ field: "film_vendor_id", order: "desc" }],
    },
  });
  const { filters, setFilters, setCurrent } = table;
  const { tableProps, columnFilter } = useReferenceHeaderFilters(table, FILM_VENDORS_HEADER_FILTERS);
  const { highlightProps } = useHighlightRow("film_vendor_id", tableProps.dataSource);
  const { show } = useNavigation();

  return (
    <LocalizedList>
      <ReferenceFilterBar storageKey="film_vendors" config={FILM_VENDORS_FILTERS} filters={filters} setFilters={setFilters} setCurrent={setCurrent} />
      <Table
        {...tableProps}
        {...highlightProps}
        rowKey="film_vendor_id"
        onRow={(record) => ({
          onDoubleClick: () => {
            show("film_vendors", record.film_vendor_id);
          },
        })}
      >
        <Table.Column dataIndex="film_vendor_id" title="ID" sorter />
        <Table.Column dataIndex="film_vendor_name" {...columnFilter("film_vendor_name")} title="Название" sorter />
        <Table.Column dataIndex="ref_key_1c" title="Ключ 1С" />
        <Table.Column
          dataIndex="is_active"
          title="Активен"
          sorter
          render={(value: boolean) => (
            <Badge status={value ? "success" : "default"} text={value ? "Активен" : "Неактивен"} />
          )}
        />
        <Table.Column
          title="Действия"
          render={(_, record: any) => (
            <Space>
              <ShowButton hideText size="small" recordItemId={record.film_vendor_id} />
              <EditButton hideText size="small" recordItemId={record.film_vendor_id} />
            </Space>
          )}
        />
      </Table>
    </LocalizedList>
  );
};
