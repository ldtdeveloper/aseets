import { useState } from 'react';
import { App, Button, Form, Input, Modal, Table } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, errorText, post, put } from '../api';

export function DepartmentsPage() {
  const { user } = useAuth();
  const { message } = App.useApp();
  const { data, reload, loading } = useGet<any[]>('/departments');
  const [editing, setEditing] = useState<any | null>(null);
  const [form] = Form.useForm();
  const edit = can.manageMasters(user?.role);
  return (
    <>
      <div className="page-head">
        <h2>Departments</h2>
        {edit && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing({})}>New department</Button>}
      </div>
      <Table rowKey="id" loading={loading} dataSource={data} pagination={false} columns={[
        { title: 'Name', dataIndex: 'name' }, { title: 'Code', dataIndex: 'code' }, { title: 'Cost centre', dataIndex: 'cost_center' },
        { title: 'Assets', dataIndex: 'asset_count', render: (n, r: any) => <Link to={`/assets?department_id=${r.id}`}>{n}</Link> },
        ...(edit ? [{ title: '', render: (r: any) => <Button size="small" onClick={() => setEditing(r)}>Edit</Button> }] : []),
      ]} />
      <Modal open={!!editing} title={editing?.id ? 'Edit department' : 'New department'} onCancel={() => setEditing(null)} onOk={() => form.submit()} destroyOnHidden
        afterOpenChange={(o) => o && form.setFieldsValue(editing)}>
        <Form form={form} layout="vertical" onFinish={async (v) => {
          try { if (editing.id) await put(`/departments/${editing.id}`, v); else await post('/departments', v); message.success('Saved'); setEditing(null); reload(); }
          catch (e) { message.error(errorText(e)); }
        }}>
          <Form.Item name="name" label="Name" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="code" label="Code" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="cost_center" label="Cost centre (as in SAP / ERPNext)"><Input /></Form.Item>
        </Form>
      </Modal>
    </>
  );
}
