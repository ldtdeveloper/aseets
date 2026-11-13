import { useEffect, useState } from 'react';
import { Alert, App, Button, Card, Col, Form, Input, Radio, Row, Space, Switch, Tag, Typography } from 'antd';
import { ApiOutlined } from '@ant-design/icons';
import { useGet } from '../hooks';
import { errorText, post, put } from '../api';

/** SAP S/4HANA and ERPNext connection details. Secrets are stored encrypted and never shown again. */
export function IntegrationsPage() {
  const { message } = App.useApp();
  const { data, reload } = useGet<any>('/settings/integrations');
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const [tests, setTests] = useState<Record<string, { ok: boolean; message: string } | 'running'>>({});
  useEffect(() => { if (data) form.setFieldsValue(data); }, [data, form]);
  const sapAuth = Form.useWatch(['sap', 'auth'], form);
  const sapDeployment = Form.useWatch(['sap', 'deployment'], form);
  if (!data) return null;

  const save = async () => {
    const v = await form.validateFields();
    // fields not on screen (e.g. OAuth details while user/password is chosen) keep their saved values
    const { status: _status, ...saved } = data;
    const body = { ...saved, ...v, sap: { ...saved.sap, ...v.sap }, erpnext: { ...saved.erpnext, ...v.erpnext } };
    setBusy(true);
    try { await put('/settings/integrations', body); message.success('Saved'); reload(); return true; }
    catch (e) { message.error(errorText(e)); return false; } finally { setBusy(false); }
  };
  const test = async (t: 'sap' | 'erpnext') => {
    if (!(await save())) return;
    setTests((x) => ({ ...x, [t]: 'running' }));
    try { const r = await post(`/settings/integrations/${t}/test`); setTests((x) => ({ ...x, [t]: r })); }
    catch (e) { setTests((x) => ({ ...x, [t]: { ok: false, message: errorText(e) } })); }
  };
  const Status = ({ t }: { t: 'sap' | 'erpnext' }) => {
    const r = tests[t];
    if (r === 'running') return <Tag color="processing">Testing…</Tag>;
    if (r) return <Alert style={{ marginTop: 12 }} type={r.ok ? 'success' : 'error'} showIcon title={r.message} />;
    return data.status[t] ? <Tag>{data.status[t]}</Tag> : <Tag color="green">Details complete</Tag>;
  };
  const secret = (name: (string | number)[], label: string) => (
    <Form.Item name={name} label={label} extra="Stored encrypted; leave the dots to keep the saved value">
      <Input.Password autoComplete="new-password" visibilityToggle={false} />
    </Form.Item>
  );

  return (
    <>
      <div className="page-head">
        <h2>Integrations</h2>
        <Button type="primary" loading={busy} onClick={save}>Save</Button>
      </div>
      <Alert type="info" showIcon style={{ marginBottom: 16 }} title="Depreciation journals can be sent to SAP S/4HANA or ERPNext"
        description="Nothing is sent until an integration is switched on and its details are complete. You can always download the journal as a file from a depreciation run instead." />
      <Form form={form} layout="vertical">
        <Card size="small" style={{ marginBottom: 16 }} title={<Space><ApiOutlined />SAP S/4HANA</Space>}
          extra={<Space><Form.Item name={['sap', 'enabled']} valuePropName="checked" noStyle><Switch checkedChildren="On" unCheckedChildren="Off" /></Form.Item>
            <Button onClick={() => test('sap')}>Test connection</Button></Space>}>
          <Row gutter={16}>
            <Col xs={24} md={8}><Form.Item name={['sap', 'deployment']} label="Deployment"><Radio.Group optionType="button" options={[{ value: 'cloud', label: 'Cloud' }, { value: 'onprem', label: 'On-premise' }]} /></Form.Item></Col>
            <Col xs={24} md={16}><Form.Item name={['sap', 'base_url']} label="Base URL" extra={sapDeployment === 'cloud' ? 'e.g. https://my123456-api.s4hana.cloud.sap' : 'e.g. https://s4.example.com:44300'}><Input /></Form.Item></Col>
            <Col xs={12} md={4}><Form.Item name={['sap', 'company_code']} label="Company code"><Input placeholder="1010" /></Form.Item></Col>
            <Col xs={12} md={4}><Form.Item name={['sap', 'document_type']} label="Document type"><Input placeholder="SA" maxLength={4} /></Form.Item></Col>
            {sapDeployment === 'onprem' && <Col xs={12} md={4}><Form.Item name={['sap', 'sap_client']} label="SAP client"><Input placeholder="100" /></Form.Item></Col>}
            <Col xs={24} md={8}><Form.Item name={['sap', 'auth']} label="Sign-in"><Radio.Group optionType="button" options={[{ value: 'basic', label: 'User / password' }, { value: 'oauth2', label: 'OAuth 2.0 client' }]} /></Form.Item></Col>
          </Row>
          {sapAuth === 'oauth2' ? (
            <Row gutter={16}>
              <Col xs={24} md={10}><Form.Item name={['sap', 'token_url']} label="Token URL"><Input /></Form.Item></Col>
              <Col xs={24} md={7}><Form.Item name={['sap', 'client_id']} label="Client ID"><Input /></Form.Item></Col>
              <Col xs={24} md={7}>{secret(['sap', 'client_secret'], 'Client secret')}</Col>
            </Row>
          ) : (
            <Row gutter={16}>
              <Col xs={24} md={8}><Form.Item name={['sap', 'username']} label="Communication user"><Input autoComplete="off" /></Form.Item></Col>
              <Col xs={24} md={8}>{secret(['sap', 'password'], 'Password')}</Col>
            </Row>
          )}
          <Row gutter={16}>
            <Col xs={24} md={12}><Form.Item name={['sap', 'post_path']} label="Journal posting service path" extra="SOAP service Journal Entry – Post (JournalEntryCreateRequestConfirmation_In)"><Input style={{ fontFamily: 'monospace' }} /></Form.Item></Col>
            <Col xs={24} md={12}><Form.Item name={['sap', 'test_path']} label="Connection test path" extra="OData service read for Test connection"><Input style={{ fontFamily: 'monospace' }} /></Form.Item></Col>
          </Row>
          <Typography.Text type="secondary">In SAP, set up a communication arrangement for the journal entry scenario (cloud: SAP_COM_0002) and give the user posting rights for the company code.</Typography.Text>
          <Status t="sap" />
        </Card>

        <Card size="small" style={{ marginBottom: 16 }} title={<Space><ApiOutlined />ERPNext</Space>}
          extra={<Space><Form.Item name={['erpnext', 'enabled']} valuePropName="checked" noStyle><Switch checkedChildren="On" unCheckedChildren="Off" /></Form.Item>
            <Button onClick={() => test('erpnext')}>Test connection</Button></Space>}>
          <Row gutter={16}>
            <Col xs={24} md={12}><Form.Item name={['erpnext', 'base_url']} label="Site URL" extra="e.g. https://erp.example.com"><Input /></Form.Item></Col>
            <Col xs={24} md={12}><Form.Item name={['erpnext', 'company']} label="Company" extra="Exactly as in ERPNext"><Input /></Form.Item></Col>
            <Col xs={24} md={8}><Form.Item name={['erpnext', 'api_key']} label="API key"><Input autoComplete="off" /></Form.Item></Col>
            <Col xs={24} md={8}>{secret(['erpnext', 'api_secret'], 'API secret')}</Col>
            <Col xs={24} md={8}><Form.Item name={['erpnext', 'submit']} label="Journal entries" valuePropName="checked" extra="Off: saved as draft for review in ERPNext">
              <Switch checkedChildren="Submit" unCheckedChildren="Draft" /></Form.Item></Col>
          </Row>
          <Typography.Text type="secondary">Create the API key on an ERPNext user (User › API Access) with Accounts User rights. Use ERPNext account names (e.g. "Depreciation - ABC") in Finance settings.</Typography.Text>
          <Status t="erpnext" />
        </Card>

        <Card size="small">
          <Space align="start">
            <Form.Item name="auto_post" valuePropName="checked" noStyle><Switch /></Form.Item>
            <div><b>Send automatically when a run is posted</b><div className="muted">To every integration that is switched on. Failed sends are retried 5 times (after 2, 4, 8, 16 and 32 minutes).</div></div>
          </Space>
        </Card>
      </Form>
    </>
  );
}
