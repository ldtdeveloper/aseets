import { useState } from 'react';
import { Alert, App, Button, Card, Checkbox, Col, ColorPicker, Form, Input, InputNumber, Popconfirm, Radio, Row, Space, Table, Tag, TreeSelect, Typography } from 'antd';
import { Circle, CircleMarker, Polygon, Polyline } from 'react-leaflet';
import { useAuth } from '../auth';
import { useGet, locationTree } from '../hooks';
import { can, del, errorText, post, put } from '../api';
import { AssetPicker } from '../components/AssetPicker';
import { BaseMap, ClickHandler, FitTo, GeofenceShape } from '../components/FleetMap';

/** Draw site and yard boundaries; alerts fire when assets leave (or enter) them. */
export function GeofencesPage() {
  const { user } = useAuth();
  const { message } = App.useApp();
  const { data, reload, loading } = useGet<any[]>('/telematics/geofences');
  const live = useGet<any>('/telematics/live').data;
  const locs = useGet<any[]>('/locations').data;
  const [editing, setEditing] = useState<any | null>(null);
  const [form] = Form.useForm();
  const manage = can.manageFleet(user?.role);
  const shape = Form.useWatch('shape', form);
  const radius = Form.useWatch('radius_m', form);
  const color = Form.useWatch('color', form);

  const start = (g: any) => {
    setEditing(g);
    form.resetFields();
    form.setFieldsValue({ shape: 'circle', radius_m: 1000, alert_on_exit: true, alert_on_enter: false, active: true, color: '#4356B8', ...g,
      asset_ids: (g.assets ?? []).map((a: any) => a.id) });
  };
  const points: [number, number][] = editing?.shape === 'polygon' || shape === 'polygon' ? (editing?.polygon ?? []) : [];
  const center: [number, number] | null = editing?.center_lat != null ? [Number(editing.center_lat), Number(editing.center_lng)] : null;
  const click = (lat: number, lng: number) => {
    if (!editing) return;
    if (shape === 'polygon') setEditing({ ...editing, polygon: [...(editing.polygon ?? []), [lat, lng]] });
    else setEditing({ ...editing, center_lat: lat, center_lng: lng });
  };
  const hexColor = typeof color === 'string' ? color : color?.toHexString?.() ?? '#4356B8';
  const all = [...(data ?? []).flatMap((g) => (g.shape === 'circle' ? [[Number(g.center_lat), Number(g.center_lng)] as [number, number]] : g.polygon)),
    ...(live?.assets ?? []).map((a: any) => [a.lat, a.lng] as [number, number])];

  return (
    <>
      <div className="page-head">
        <h2>Geofences</h2>
        {manage && !editing && <Button type="primary" onClick={() => start({})}>New geofence</Button>}
      </div>
      <Row gutter={16}>
        <Col xs={24} xl={editing ? 15 : 14}>
          <Card size="small" styles={{ body: { padding: 8 } }}>
            {editing && <Alert style={{ marginBottom: 8 }} type="info" showIcon
              title={shape === 'polygon' ? 'Click the map to add corners, in order. At least 3.' : 'Click the map to place the centre, then set the radius.'} />}
            <BaseMap height={560}>
              <ClickHandler onClick={click} />
              {(data ?? []).filter((g) => g.id !== editing?.id).map((g) => <GeofenceShape key={g.id} g={g} />)}
              {(live?.assets ?? []).map((a: any) => <CircleMarker key={a.asset_id} center={[a.lat, a.lng]} radius={4} pathOptions={{ color: '#333', fillOpacity: 1 }} />)}
              {editing && shape === 'circle' && center && <Circle center={center} radius={Number(radius) || 100} pathOptions={{ color: hexColor, weight: 3, fillOpacity: 0.15 }} />}
              {editing && shape === 'polygon' && points.length >= 3 && <Polygon positions={points} pathOptions={{ color: hexColor, weight: 3, fillOpacity: 0.15 }} />}
              {editing && shape === 'polygon' && points.length > 0 && points.length < 3 && <Polyline positions={points} pathOptions={{ color: hexColor, weight: 3 }} />}
              {editing && shape === 'polygon' && points.map((p, i) => <CircleMarker key={i} center={p} radius={4} pathOptions={{ color: hexColor, fillOpacity: 1 }} />)}
              {!editing && <FitTo points={all} maxZoom={13} />}
            </BaseMap>
          </Card>
        </Col>
        <Col xs={24} xl={editing ? 9 : 10}>
          {editing ? (
            <Card size="small" title={editing.id ? `Edit ${editing.name}` : 'New geofence'}>
              <Form form={form} layout="vertical" onFinish={async (v) => {
                const body = {
                  ...v, color: hexColor, location_id: v.location_id ?? null, asset_ids: v.asset_ids ?? [],
                  polygon: v.shape === 'polygon' ? editing.polygon : null,
                  center_lat: v.shape === 'circle' ? editing.center_lat : null, center_lng: v.shape === 'circle' ? editing.center_lng : null,
                  radius_m: v.shape === 'circle' ? v.radius_m : null,
                };
                try {
                  if (editing.id) await put(`/telematics/geofences/${editing.id}`, body); else await post('/telematics/geofences', body);
                  message.success('Saved'); setEditing(null); reload();
                } catch (e) { message.error(errorText(e)); }
              }}>
                <Form.Item name="name" label="Name" rules={[{ required: true }]}><Input placeholder="e.g. Plant 1 yard" /></Form.Item>
                <Space wrap>
                  <Form.Item name="shape" label="Shape"><Radio.Group optionType="button" options={[{ value: 'circle', label: 'Circle' }, { value: 'polygon', label: 'Polygon' }]} /></Form.Item>
                  {shape === 'circle' && <Form.Item name="radius_m" label="Radius"><InputNumber min={10} max={500000} step={100} addonAfter="m" /></Form.Item>}
                  <Form.Item name="color" label="Colour"><ColorPicker disabledAlpha /></Form.Item>
                </Space>
                {shape === 'polygon' && (
                  <Space style={{ marginBottom: 12 }}>
                    <Typography.Text type="secondary">{points.length} corners</Typography.Text>
                    <Button size="small" disabled={!points.length} onClick={() => setEditing({ ...editing, polygon: points.slice(0, -1) })}>Undo last</Button>
                    <Button size="small" disabled={!points.length} onClick={() => setEditing({ ...editing, polygon: [] })}>Clear</Button>
                  </Space>
                )}
                <Form.Item name="location_id" label="Location (optional)"><TreeSelect allowClear treeData={locationTree(locs)} treeDefaultExpandAll /></Form.Item>
                <Form.Item name="asset_ids" label="Applies to" extra="Leave empty to watch every tracked asset"><AssetPicker multiple placeholder="All tracked assets" /></Form.Item>
                <Space wrap>
                  <Form.Item name="alert_on_exit" valuePropName="checked" noStyle><Checkbox>Alert when an asset leaves</Checkbox></Form.Item>
                  <Form.Item name="alert_on_enter" valuePropName="checked" noStyle><Checkbox>Alert when an asset enters</Checkbox></Form.Item>
                  <Form.Item name="active" valuePropName="checked" noStyle><Checkbox>Active</Checkbox></Form.Item>
                </Space>
                <Space style={{ marginTop: 16 }}>
                  <Button type="primary" htmlType="submit">Save</Button>
                  <Button onClick={() => setEditing(null)}>Cancel</Button>
                </Space>
              </Form>
            </Card>
          ) : (
            <Table size="small" rowKey="id" loading={loading} dataSource={data} pagination={false} columns={[
              { title: 'Name', render: (g: any) => <Space><span className="dot" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: g.color }} />{g.name}{!g.active && <Tag>Off</Tag>}</Space> },
              { title: 'Shape', render: (g: any) => (g.shape === 'circle' ? `Circle ${Number(g.radius_m) >= 1000 ? `${Number(g.radius_m) / 1000} km` : `${g.radius_m} m`}` : `Polygon, ${g.polygon.length} corners`) },
              { title: 'Alerts', render: (g: any) => [g.alert_on_exit && 'leave', g.alert_on_enter && 'enter'].filter(Boolean).join(', ') || '-' },
              { title: 'Assets', render: (g: any) => (g.assets.length ? g.assets.length : 'All') },
              { title: 'Inside now', dataIndex: 'inside_now', align: 'right' },
              ...(manage ? [{ title: '', render: (g: any) => (
                <Space size={4}>
                  <Button size="small" onClick={() => start(g)}>Edit</Button>
                  <Popconfirm title="Delete this geofence?" onConfirm={() => del(`/telematics/geofences/${g.id}`).then(() => { message.success('Deleted'); reload(); }).catch((e) => message.error(errorText(e)))}>
                    <Button size="small" danger>Delete</Button>
                  </Popconfirm>
                </Space>
              ) }] : []),
            ]} />
          )}
        </Col>
      </Row>
    </>
  );
}
