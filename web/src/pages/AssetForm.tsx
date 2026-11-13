import { useEffect, useState } from 'react';
import { App, Button, Card, Col, DatePicker, Form, Input, InputNumber, Row, Space, TreeSelect, Typography, Select } from 'antd';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { useGet, categoryTree, locationTree } from '../hooks';
import { DEP_METHOD, errorText, get, post, put, ApiError } from '../api';
import { DynamicFields, fromApiAttributes, toApiAttributes } from '../components/DynamicFields';

const DATE_CORE = ['acquisition_date', 'capitalization_date', 'warranty_expiry'];

export function AssetFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [catId, setCatId] = useState<string | undefined>(params.get('category_id') ?? undefined);
  const [busy, setBusy] = useState(false);
  const cats = useGet<any[]>('/categories').data;
  const locs = useGet<any[]>('/locations').data;
  const depts = useGet<any[]>('/departments').data;
  const cat = useGet<any>(catId ? `/categories/${catId}` : null).data;
  const fields = catId && cat?.id === catId ? cat.template.fields : [];

  // editing: load the asset once its category template is known
  useEffect(() => {
    if (!id) return;
    get(`/assets/${id}`).then((a) => {
      setCatId(a.category_id);
      const core: any = { ...a };
      for (const k of DATE_CORE) core[k] = a[k] ? dayjs(a[k]) : undefined;
      core.cost = a.cost === null ? undefined : Number(a.cost);
      for (const k of ['salvage_percent', 'uop_total_units', 'uop_start_reading']) core[k] = a[k] === null ? undefined : Number(a[k]);
      core.useful_life_years = a.useful_life_months ? a.useful_life_months / 12 : undefined;
      form.setFieldsValue({ ...core, attributes: fromApiAttributes(a.template.fields, a.attributes) });
    });
  }, [id, form]);

  const save = async (v: any) => {
    setBusy(true);
    const body: any = { ...v, attributes: toApiAttributes(fields, v.attributes) };
    for (const k of DATE_CORE) body[k] = v[k] ? dayjs(v[k]).format('YYYY-MM-DD') : null;
    for (const k of ['location_id', 'department_id', 'vendor', 'po_number', 'invoice_number', 'rfid_epc', 'cost', 'dep_method', 'salvage_percent',
      'uop_meter_key', 'uop_total_units', 'uop_start_reading']) if (body[k] === undefined || body[k] === '') body[k] = null;
    body.useful_life_months = v.useful_life_years ? Math.round(v.useful_life_years * 12) : null;
    delete body.useful_life_years;
    if (!body.rfid_epc) delete body.rfid_epc;
    try {
      const r = id ? await put(`/assets/${id}`, body) : await post('/assets', { ...body, category_id: catId });
      message.success(id ? 'Saved' : `Registered ${r.asset_no}`);
      nav(`/assets/${r.id}`);
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.details)) {
        form.setFields(e.details.filter((d: any) => d.field).map((d: any) => ({ name: ['attributes', d.field], errors: [d.message] })));
      }
      message.error(errorText(e));
    } finally { setBusy(false); }
  };

  return (
    <>
      <div className="page-head"><h2>{id ? 'Edit asset' : 'Register asset'}</h2></div>
      <Form form={form} layout="vertical" onFinish={save} scrollToFirstError>
        <Card size="small" title="Category" style={{ marginBottom: 16 }}>
          <TreeSelect style={{ width: 360 }} placeholder="Choose the asset category" treeData={categoryTree(cats?.filter((c) => c.active))}
            value={catId} onChange={setCatId} disabled={!!id} treeDefaultExpandAll />
          {cat?.description && <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }}>{cat.description}</Typography.Paragraph>}
        </Card>
        {catId && (
          <>
            <Card size="small" title="General" style={{ marginBottom: 16 }}>
              <Row gutter={16}>
                <Col xs={24} lg={16}><Form.Item name="name" label="Asset name" rules={[{ required: true }]}><Input placeholder="e.g. Tata Signa tipper, Dell laptop" /></Form.Item></Col>
                <Col xs={24} md={12} lg={8}><Form.Item name="location_id" label="Location"><TreeSelect allowClear treeData={locationTree(locs)} treeDefaultExpandAll showSearch treeNodeFilterProp="title" /></Form.Item></Col>
                <Col xs={24} md={12} lg={8}><Form.Item name="department_id" label="Department / cost centre"><Select allowClear showSearch optionFilterProp="label" options={depts?.map((d) => ({ value: d.id, label: `${d.name} (${d.cost_center ?? d.code})` }))} /></Form.Item></Col>
                <Col xs={24} md={12} lg={8}><Form.Item name="rfid_epc" label="RFID EPC" tooltip="Leave blank to generate one. Fill it if the tag is already encoded." rules={[{ pattern: /^[0-9A-Fa-f]{8,64}$/, message: 'Hex characters only' }]}><Input style={{ fontFamily: 'monospace' }} /></Form.Item></Col>
              </Row>
            </Card>
            <Card size="small" title="Purchase and finance" style={{ marginBottom: 16 }}>
              <Row gutter={16}>
                <Col xs={24} md={12} lg={6}><Form.Item name="acquisition_date" label="Acquisition date"><DatePicker style={{ width: '100%' }} format="DD MMM YYYY" /></Form.Item></Col>
                <Col xs={24} md={12} lg={6}><Form.Item name="capitalization_date" label="Capitalisation date" tooltip="Depreciation starts from this date. Defaults to acquisition date."><DatePicker style={{ width: '100%' }} format="DD MMM YYYY" /></Form.Item></Col>
                <Col xs={24} md={12} lg={6}><Form.Item name="cost" label="Cost (INR)"><InputNumber style={{ width: '100%' }} min={0} formatter={(v) => (v ? Number(v).toLocaleString('en-IN') : '')} parser={(v) => Number((v ?? '').replace(/,/g, '')) as any} /></Form.Item></Col>
                <Col xs={24} md={12} lg={6}><Form.Item name="warranty_expiry" label="Warranty expiry"><DatePicker style={{ width: '100%' }} format="DD MMM YYYY" /></Form.Item></Col>
                <Col xs={24} md={12} lg={8}><Form.Item name="vendor" label="Vendor"><Input /></Form.Item></Col>
                <Col xs={24} md={12} lg={8}><Form.Item name="po_number" label="PO number"><Input /></Form.Item></Col>
                <Col xs={24} md={12} lg={8}><Form.Item name="invoice_number" label="Invoice number"><Input /></Form.Item></Col>
              </Row>
            </Card>
            <Card size="small" title="Depreciation (leave blank to follow the category)" style={{ marginBottom: 16 }}>
              <Row gutter={16}>
                <Col xs={24} md={12} lg={6}><Form.Item name="dep_method" label="Method" extra={cat ? `Category: ${DEP_METHOD[cat.depreciation_method]}` : undefined}>
                  <Select allowClear options={Object.entries(DEP_METHOD).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
                <Col xs={12} md={6} lg={4}><Form.Item name="useful_life_years" label="Useful life (years)" extra={cat?.useful_life_months ? `Category: ${cat.useful_life_months / 12}` : undefined}>
                  <InputNumber min={0.5} step={0.5} style={{ width: '100%' }} /></Form.Item></Col>
                <Col xs={12} md={6} lg={4}><Form.Item name="salvage_percent" label="Salvage %" extra={cat ? `Category: ${Number(cat.salvage_percent)}%` : undefined}>
                  <InputNumber min={0} max={100} style={{ width: '100%' }} /></Form.Item></Col>
                <Form.Item noStyle shouldUpdate={(p, c) => p.dep_method !== c.dep_method}>
                  {({ getFieldValue }) => ((getFieldValue('dep_method') ?? cat?.depreciation_method) === 'units_of_production' ? (
                    <>
                      <Col xs={24} md={8} lg={4}><Form.Item name="uop_meter_key" label="Meter" rules={[{ required: true, message: 'Choose the meter' }]}>
                        <Select options={fields.filter((f: any) => (f.type === 'number' || f.type === 'integer') && /(odometer|hours|meter|reading|cycles|_km$)/.test(f.key))
                          .map((f: any) => ({ value: f.key, label: f.label }))} /></Form.Item></Col>
                      <Col xs={12} md={8} lg={3}><Form.Item name="uop_total_units" label="Total units over life" rules={[{ required: true }]}><InputNumber min={1} style={{ width: '100%' }} /></Form.Item></Col>
                      <Col xs={12} md={8} lg={3}><Form.Item name="uop_start_reading" label="Reading when bought"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col>
                    </>
                  ) : null)}
                </Form.Item>
              </Row>
            </Card>
            {fields.length > 0 && <DynamicFields fields={fields} />}
            <Space>
              <Button type="primary" htmlType="submit" loading={busy}>{id ? 'Save changes' : 'Register asset'}</Button>
              <Button onClick={() => nav(-1)}>Cancel</Button>
            </Space>
          </>
        )}
      </Form>
    </>
  );
}
