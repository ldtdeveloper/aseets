import { useState } from 'react';
import { App, Button, Form, Input, InputNumber, Modal, Select, Space, Table, TreeSelect } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { useGet, locationTree } from '../hooks';
import { can, errorText, post, put } from '../api';

const TYPES = ['site', 'building', 'floor', 'room', 'yard', 'warehouse', 'other'];

export function LocationsPage() {
  const { user } = useAuth();
  const { message } = App.useApp();
  const { data, reload, loading } = useGet<any[]>('/locations');
  const [editing, setEditing] = useState<any | null>(null);
  const [form] = Form.useForm();
  const nest = (l: any): any => { const kids = (data ?? []).filter((x) => x.parent_id === l.id).map(nest); return { ...l, children: kids.length ? kids : undefined }; };
  const rows = (data ?? []).filter((l) => !l.parent_id).map(nest);
  const edit = can.manageMasters(user?.role);
  return (
    <>
      <div className="page-head">
        <h2>Locations</h2>
        {edit && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing({ type: 'site' })}>New location</Button>}
      </div>
      <Table rowKey="id" loading={loading} dataSource={rows} pagination={false} expandable={{ defaultExpandAllRows: true }} columns={[
        { title: 'Name', dataIndex: 'name' },
        { title: 'Code', dataIndex: 'code' },
        { title: 'Type', dataIndex: 'type' },
        { title: 'GPS', render: (r: any) => (r.latitude ? `${Number(r.latitude)}, ${Number(r.longitude)}` : '') },
        { title: 'Assets', dataIndex: 'asset_count', render: (n, r: any) => <Link to={`/assets?location_id=${r.id}`}>{n}</Link> },
        ...(edit ? [{ title: '', render: (r: any) => (
          <Space><Button size="small" onClick={() => setEditing(r)}>Edit</Button><Button size="small" onClick={() => setEditing({ parent_id: r.id, type: 'room' })}>Add inside</Button></Space>
        ) }] : []),
      ]} />
      <Modal open={!!editing} title={editing?.id ? 'Edit location' : 'New location'} onCancel={() => setEditing(null)} onOk={() => form.submit()} destroyOnHidden
        afterOpenChange={(o) => o && form.setFieldsValue({ ...editing, latitude: editing?.latitude ? Number(editing.latitude) : undefined, longitude: editing?.longitude ? Number(editing.longitude) : undefined })}>
        <Form form={form} layout="vertical" onFinish={async (v) => {
          try {
            const body = { ...v, parent_id: v.parent_id ?? null, latitude: v.latitude ?? null, longitude: v.longitude ?? null };
            if (editing.id) await put(`/locations/${editing.id}`, body); else await post('/locations', body);
            message.success('Saved'); setEditing(null); reload();
          } catch (e) { message.error(errorText(e)); }
        }}>
          <Form.Item name="name" label="Name" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="code" label="Code" rules={[{ required: true }]} extra="Short unique code, used in CSV imports"><Input /></Form.Item>
          <Form.Item name="type" label="Type" rules={[{ required: true }]}><Select options={TYPES.map((t) => ({ value: t, label: t }))} /></Form.Item>
          <Form.Item name="parent_id" label="Inside"><TreeSelect allowClear treeData={locationTree(data?.filter((l) => l.id !== editing?.id))} treeDefaultExpandAll /></Form.Item>
          <Form.Item name="address" label="Address"><Input.TextArea rows={2} /></Form.Item>
          <Space>
            <Form.Item name="latitude" label="Latitude"><InputNumber min={-90} max={90} /></Form.Item>
            <Form.Item name="longitude" label="Longitude"><InputNumber min={-180} max={180} /></Form.Item>
          </Space>
        </Form>
      </Modal>
    </>
  );
}
