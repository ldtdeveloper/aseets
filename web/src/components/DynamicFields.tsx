import { Card, Checkbox, Col, DatePicker, Form, Input, InputNumber, Row, Select, Space, Typography } from 'antd';
import dayjs from 'dayjs';
import type { FieldSpec } from '../api';

/**
 * Renders a category's attribute template as form inputs, grouped by `group`.
 * Values live under the form's `attributes` key. Dates are dayjs in the form and
 * converted with `toApiAttributes` / `fromApiAttributes`.
 */
export function DynamicFields({ fields }: { fields: FieldSpec[] }) {
  const groups = new Map<string, FieldSpec[]>();
  for (const f of fields) {
    const g = f.group ?? 'Details';
    groups.set(g, [...(groups.get(g) ?? []), f]);
  }
  return (
    <>
      {[...groups.entries()].map(([g, fs]) => (
        <Card key={g} size="small" title={g} style={{ marginBottom: 16 }}>
          <Row gutter={16}>
            {fs.map((f) => (
              <Col key={f.key} xs={24} md={f.type === 'textarea' || f.type === 'geo_polygon' ? 24 : 12} lg={f.type === 'textarea' || f.type === 'geo_polygon' ? 24 : 8}>
                <FieldInput f={f} />
              </Col>
            ))}
          </Row>
        </Card>
      ))}
    </>
  );
}

function FieldInput({ f }: { f: FieldSpec }) {
  const label = (
    <span>
      {f.label}{f.unit ? <Typography.Text type="secondary"> ({f.unit})</Typography.Text> : null}
      {f.inheritedFrom ? <Typography.Text type="secondary" style={{ fontSize: 11 }}> · from {f.inheritedFrom}</Typography.Text> : null}
    </span>
  );
  const rules = f.required ? [{ required: true, message: `${f.label} is required` }] : [];
  const name = ['attributes', f.key];
  const common = { name, label, rules, tooltip: f.help };
  switch (f.type) {
    case 'textarea': return <Form.Item {...common}><Input.TextArea rows={2} /></Form.Item>;
    case 'number': case 'integer':
      return <Form.Item {...common}><InputNumber style={{ width: '100%' }} min={f.min} max={f.max} precision={f.type === 'integer' ? 0 : undefined} /></Form.Item>;
    case 'date': return <Form.Item {...common}><DatePicker style={{ width: '100%' }} format="DD MMM YYYY" /></Form.Item>;
    case 'boolean': return <Form.Item {...common} valuePropName="checked"><Checkbox>Yes</Checkbox></Form.Item>;
    case 'select': return <Form.Item {...common}><Select allowClear options={f.options!.map((o) => ({ value: o, label: o }))} /></Form.Item>;
    case 'multiselect': return <Form.Item {...common}><Select mode="multiple" allowClear options={f.options!.map((o) => ({ value: o, label: o }))} /></Form.Item>;
    case 'email': return <Form.Item {...common} rules={[...rules, { type: 'email' }]}><Input /></Form.Item>;
    case 'url': return <Form.Item {...common} rules={[...rules, { type: 'url' }]}><Input /></Form.Item>;
    case 'gps_point':
      return (
        <Form.Item label={label} tooltip={f.help} required={f.required}>
          <Space.Compact style={{ width: '100%' }}>
            <Form.Item name={[...name, 'lat']} noStyle rules={rules}><InputNumber placeholder="Latitude" min={-90} max={90} style={{ width: '50%' }} /></Form.Item>
            <Form.Item name={[...name, 'lng']} noStyle rules={rules}><InputNumber placeholder="Longitude" min={-180} max={180} style={{ width: '50%' }} /></Form.Item>
          </Space.Compact>
        </Form.Item>
      );
    case 'geo_polygon':
      return (
        <Form.Item {...common} extra="List of [latitude, longitude] points, e.g. [[18.76, 73.86], [18.76, 73.87], [18.75, 73.87]]"
          rules={[...rules, { validator: (_, v) => { if (!v) return Promise.resolve(); try { const p = JSON.parse(v); return Array.isArray(p) && p.length >= 3 ? Promise.resolve() : Promise.reject(new Error('At least 3 points')); } catch { return Promise.reject(new Error('Not valid JSON')); } } }]}>
          <Input.TextArea rows={2} style={{ fontFamily: 'monospace' }} />
        </Form.Item>
      );
    default: return <Form.Item {...common}><Input /></Form.Item>;
  }
}

/** API values → form values */
export function fromApiAttributes(fields: FieldSpec[], attrs: Record<string, any> = {}) {
  const out: Record<string, any> = { ...attrs };
  for (const f of fields) {
    const v = attrs[f.key];
    if (v === undefined) continue;
    if (f.type === 'date') out[f.key] = dayjs(v);
    if (f.type === 'geo_polygon') out[f.key] = JSON.stringify(v);
  }
  return out;
}

/** Form values → API values */
export function toApiAttributes(fields: FieldSpec[], vals: Record<string, any> = {}) {
  const out: Record<string, any> = {};
  for (const f of fields) {
    let v = vals[f.key];
    if (v === undefined || v === null || v === '') continue;
    if (f.type === 'date') v = dayjs(v).format('YYYY-MM-DD');
    if (f.type === 'geo_polygon' && typeof v === 'string') v = JSON.parse(v);
    if (f.type === 'gps_point' && (v.lat === undefined || v.lat === null) && (v.lng === undefined || v.lng === null)) continue;
    out[f.key] = v;
  }
  return out;
}

/** Display an attribute value as text. */
export function showValue(f: FieldSpec, v: any) {
  if (v === undefined || v === null || v === '') return <Typography.Text type="secondary">-</Typography.Text>;
  switch (f.type) {
    case 'boolean': return v ? 'Yes' : 'No';
    case 'date': {
      const d = dayjs(v);
      const days = d.diff(dayjs().startOf('day'), 'day');
      const warn = f.expiry && days <= 30;
      return <span style={warn ? { color: days < 0 ? '#cf1322' : '#d46b08', fontWeight: 600 } : undefined}>
        {d.format('DD MMM YYYY')}{f.expiry ? (days < 0 ? ` (expired ${-days} d ago)` : days <= 30 ? ` (in ${days} d)` : '') : ''}
      </span>;
    }
    case 'multiselect': return (v as string[]).join(', ');
    case 'gps_point': return <a href={`https://www.openstreetmap.org/?mlat=${v.lat}&mlon=${v.lng}#map=16/${v.lat}/${v.lng}`} target="_blank" rel="noreferrer">{v.lat}, {v.lng}</a>;
    case 'geo_polygon': return `${(v as any[]).length} boundary points`;
    case 'number': case 'integer': return `${Number(v).toLocaleString('en-IN')}${f.unit ? ` ${f.unit}` : ''}`;
    case 'url': return <a href={v} target="_blank" rel="noreferrer">{v}</a>;
    default: return String(v);
  }
}
