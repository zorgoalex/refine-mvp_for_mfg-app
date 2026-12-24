import { nameRule } from '../../utils/nameRules';
import { Edit, useSelect } from "@refinedev/antd";
import { IResourceComponentsProps } from "@refinedev/core";
import { Form, Input, Switch, Select, Checkbox, Typography } from "antd";
import { useFormWithHighlight } from "../../hooks/useFormWithHighlight";
import { ReferenceSortOrderFormItem } from "../../components/ReferenceSortOrder";
import { FilmSuppliersBlock } from "../../components/materialSuppliers/FilmSuppliersBlock";
import { FilmNomenclatureBlock } from "./FilmNomenclatureBlock";
import { useFilmOnecLink } from "./useFilmOnecLink";

export const FilmEdit: React.FC<IResourceComponentsProps> = () => {
  const { formProps, saveButtonProps, queryResult } = useFormWithHighlight({
    resource: "films",
    idField: "film_id",
    action: "edit",
  });
  const current = queryResult?.data?.data;
  // Связь с 1С обновляется отдельно от записи формы: перечитывание записи сбросило бы несохранённые правки.
  const onecLink = useFilmOnecLink(current?.film_id, current?.ref_key_1c);
  const { selectProps: typeSelectProps } = useSelect({
    resource: "film_types",
    optionLabel: "film_type_name",
    optionValue: "film_type_id",
    defaultValue: current?.film_type_id,
  });
  const { selectProps: vendorSelectProps } = useSelect({
    resource: "vendors",
    optionLabel: "vendor_name",
    optionValue: "vendor_id",
    defaultValue: current?.vendor_id,
  });

  return (
    <Edit saveButtonProps={saveButtonProps}>
      <Form {...formProps} layout="vertical">
        <Form.Item
          label="Name"
          name="film_name"
          rules={[...([
            {
              required: true,
            },
          ]), nameRule("film_name")]}
        >
          <Input />
        </Form.Item>
        <Form.Item label="Film Type" name="film_type_id">
          <Select {...typeSelectProps} />
        </Form.Item>
        <Form.Item label="Производитель" name="vendor_id" rules={[{ required: true, message: 'Выберите производителя' }]}>
          <Select {...vendorSelectProps} />
        </Form.Item>
        <Form.Item label="Тип номенклатуры" name="nomenclature_type" rules={[{ max: 50, message: 'Максимум 50 символов' }]}><Input maxLength={50} /></Form.Item>
        <Form.Item label="Категория номенклатуры" name="nomenclature_category" rules={[{ max: 150, message: 'Максимум 150 символов' }]}><Input maxLength={150} /></Form.Item>
        <Form.Item label="Примечание" name="note" rules={[{ max: 2000, message: 'Максимум 2000 символов' }]}><Input.TextArea maxLength={2000} showCount autoSize={{ minRows: 2, maxRows: 6 }} /></Form.Item>
        <Form.Item label="Texture" name="film_texture" valuePropName="checked">
          <Switch />
        </Form.Item>
        <Form.Item label="Ref Key 1C"><Typography.Text copyable>{onecLink.ref ?? '—'}</Typography.Text></Form.Item>
        <Form.Item label="Активен" name="is_active" valuePropName="checked">
          <Checkbox>Активен</Checkbox>
        </Form.Item>
        <ReferenceSortOrderFormItem />
      </Form>
      {/* Поставщики — своя команда и своя кнопка, не часть формы плёнки. */}
      <FilmSuppliersBlock filmId={current?.film_id} />
      {/* Связь с 1С — тоже своими командами, вне формы. */}
      <FilmNomenclatureBlock key={current?.film_id} filmId={current?.film_id} refKey1c={onecLink.ref} isAlias={Boolean(current?.canonical_film_id)}
        onChanged={(ref) => { void onecLink.refresh(ref); }} />
    </Edit>
  );
};
