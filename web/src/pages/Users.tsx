import { useState } from 'react';
import { App, Button, Form, Input, Modal, Select, Table, Tag } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useGet } from '../hooks';
import { errorText, post, put, ROLE_LABEL } from '../api';

export function UsersPage() {
  const { message } = App.useApp();
  const { data, reload, loading } = useGet<any[]>('/users');
  const depts = useGet<any[]>('/departments').data;
  const [editing, setEditing] = useState<any | null>(null);
  const [form] = Form.useForm();
  return (
    <>
      <div className="page-head">
        <h2>Users</h2>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing({ role: 'employee', active: true })}>New user</Button>
      </div>
      <Table rowKey="id" loading={loading} dataSource={data} pagination={false} columns={[
        { title: 'Name', dataIndex: 'name' }, { title: 'Email', dataIndex: 'email' }, { title: 'Employee code', dataIndex: 'employee_code' },
        { title: 'Role', dataIndex: 'role', render: (r) => ROLE_LABEL[r as keyof typeof ROLE_LABEL] },
        { title: 'Department', dataIndex: 'department_name' },
        { title: '', dataIndex: 'active', render: (a) => (a ? null : <Tag>Inactive</Tag>) },
        { title: '', render: (r: any) => <Button size="small" onClick={() => setEditing(r)}>Edit</Button> },
      ]} />
      <Modal open={!!editing} title={editing?.id ? 'Edit user' : 'New user'} onCancel={() => setEditing(null)} onOk={() => form.submit()} destroyOnHidden
        afterOpenChange={(o) => o && form.setFieldsValue({ ...editing, password: undefined })}>
        <Form form={form} layout="vertical" onFinish={async (v) => {
          try {
            const body = { ...v, department_id: v.department_id ?? null, employee_code: v.employee_code || null, password: v.password || undefined };
            if (editing.id) await put(`/users/${editing.id}`, body); else await post('/users', body);
            message.success('Saved'); setEditing(null); reload();
          } catch (e) { message.error(errorText(e)); }
        }}>
          <Form.Item name="name" label="Name" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email' }]}><Input /></Form.Item>
          <Form.Item name="employee_code" label="Employee code"><Input /></Form.Item>
          <Form.Item name="role" label="Role" rules={[{ required: true }]}><Select options={Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label }))} /></Form.Item>
          <Form.Item name="department_id" label="Department"><Select allowClear options={depts?.map((d) => ({ value: d.id, label: d.name }))} /></Form.Item>
          <Form.Item name="password" label={editing?.id ? 'New password (leave blank to keep)' : 'Password'} rules={[{ required: !editing?.id, min: 8 }]}><Input.Password autoComplete="new-password" /></Form.Item>
          {editing?.id && <Form.Item name="active" label="Status"><Select options={[{ value: true, label: 'Active' }, { value: false, label: 'Inactive (cannot sign in)' }]} /></Form.Item>}
        </Form>
      </Modal>
    </>
  );
}
