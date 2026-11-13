import { useRef, useState } from 'react';
import { Alert, App, Button, Card, DatePicker, Descriptions, Drawer, Empty, Input, Modal, Space, Table, Tabs, Tag, Typography } from 'antd';
import { CalculatorOutlined, DownloadOutlined, SendOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import dayjs from 'dayjs';
import { useAuth } from '../auth';
import { useGet } from '../hooks';
import { can, DEP_METHOD, del, download, errorText, get, money, post } from '../api';

const RUN_STATUS: Record<string, { label: string; color: string }> = {
  draft: { label: 'Draft', color: 'gold' }, posted: { label: 'Posted', color: 'green' }, reversed: { label: 'Reversed', color: 'default' },
};
const EXPORT_STATUS: Record<string, string> = { queued: 'blue', sending: 'processing', posted: 'green', failed: 'red', cancelled: 'default' };
const TARGET = { sap: 'SAP S/4HANA', erpnext: 'ERPNext' } as Record<string, string>;
const inr2 = (v: unknown) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(Number(v ?? 0));

/** Monthly depreciation runs of the company book: calculate a draft, check it, post it, send the journal. */
export function DepreciationPage() {
  const { user } = useAuth();
  const { message } = App.useApp();
  const { data: runs, reload, loading } = useGet<any[]>('/depreciation/runs');
  const settings = useGet<any>('/settings/finance').data;
  const [month, setMonth] = useState(dayjs().subtract(1, 'month'));
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const manage = can.manageFinance(user?.role);

  return (
    <>
      <div className="page-head">
        <div>
          <h2>Depreciation</h2>
          <Typography.Text type="secondary">Company book · {settings ? `${settings.prorata === 'days' ? 'pro-rata by days' : 'pro-rata by months'} · financial year from ${dayjs().month(settings.fy_start_month - 1).format('MMMM')}` : ''}
            {settings?.locked_until ? ` · posted up to ${dayjs(settings.locked_until).format('DD MMM YYYY')}` : ' · nothing posted yet'}</Typography.Text>
        </div>
        {manage && (
          <Space wrap>
            <DatePicker picker="month" value={month} onChange={(v) => v && setMonth(v)} format="MMM YYYY" allowClear={false}
              disabledDate={(d) => d.isAfter(dayjs(), 'month')} />
            <Button type="primary" icon={<CalculatorOutlined />} loading={busy} onClick={async () => {
              setBusy(true);
              try { const r = await post('/depreciation/runs', { period: month.format('YYYY-MM') }); message.success('Draft calculated'); reload(); setOpen(r.id); }
              catch (e) { message.error(errorText(e)); } finally { setBusy(false); }
            }}>Calculate {month.format('MMM YYYY')}</Button>
          </Space>
        )}
      </div>
      <Alert type="info" showIcon style={{ marginBottom: 16 }} title="How runs work"
        description="Each run charges everything due up to the end of its month that earlier posted runs have not charged, so the first run catches up from each asset's capitalisation date. Check the draft, then post it: posted months are locked (no back-dated disposals or revaluations). Reverse the latest posted run to correct it." />
      <Table rowKey="id" loading={loading} dataSource={runs} pagination={{ pageSize: 24, hideOnSinglePage: true }}
        onRow={(r: any) => ({ onClick: () => setOpen(r.id), style: { cursor: 'pointer' } })}
        locale={{ emptyText: <Empty description="No runs yet. Pick a month and calculate it." /> }}
        columns={[
          { title: 'Month', dataIndex: 'period_start', render: (d) => <b>{dayjs(d).format('MMM YYYY')}</b> },
          { title: 'Status', dataIndex: 'status', render: (s) => <Tag color={RUN_STATUS[s].color}>{RUN_STATUS[s].label}</Tag> },
          { title: 'Depreciation', dataIndex: 'total', align: 'right', render: (v) => inr2(v) },
          { title: 'Assets', dataIndex: 'asset_count', align: 'right' },
          { title: 'Warnings', dataIndex: 'warnings', render: (w: any[]) => (w.length ? <Tag color="orange">{w.length}</Tag> : '') },
          { title: 'Sent to ERP', dataIndex: 'exports', render: (x: any[] | null) => (x ?? []).map((e) => <Tag key={e.target} color={EXPORT_STATUS[e.status]}>{TARGET[e.target]}: {e.status}</Tag>) },
          { title: 'By', render: (r: any) => (r.status === 'draft' ? r.created_by_name : r.status === 'posted' ? `${r.posted_by_name} · ${dayjs(r.posted_at).format('DD MMM YYYY')}` : `${r.reversed_by_name} · ${r.reverse_reason}`) },
        ]} />
      <RunDrawer id={open} onClose={() => setOpen(null)} onChange={reload} />
    </>
  );
}

function RunDrawer({ id, onClose, onChange }: { id: string | null; onClose: () => void; onChange: () => void }) {
  const { user } = useAuth();
  const { message, modal } = App.useApp();
  const { data: r, reload } = useGet<any>(id ? `/depreciation/runs/${id}` : null);
  const integrations = useGet<any>(id && can.manageFinance(user?.role) ? '/settings/integrations' : null).data;
  const reason = useRef('');
  const manage = can.manageFinance(user?.role);
  const refresh = () => { reload(); onChange(); };
  const act = async (fn: () => Promise<any>, ok: string) => {
    try { const res = await fn(); if (res?.warning) message.warning(res.warning, 8); else message.success(ok); refresh(); } catch (e) { message.error(errorText(e)); }
  };
  const show = r && r.id === id;
  const label = show ? dayjs(r.period_start).format('MMMM YYYY') : '';

  return (
    <Drawer open={!!id} onClose={onClose} size="large" title={show ? <>Depreciation {label} <Tag color={RUN_STATUS[r.status].color}>{RUN_STATUS[r.status].label}</Tag></> : ''}
      extra={show && manage && (
        <Space>
          {r.status === 'draft' && <Button danger onClick={() => del(`/depreciation/runs/${r.id}`)
            .then(() => { message.success('Draft deleted'); onClose(); onChange(); }).catch((e) => message.error(errorText(e)))}>Delete draft</Button>}
          {r.status === 'draft' && <Button type="primary" onClick={() => modal.confirm({
            title: `Post depreciation for ${label}?`, content: `${inr2(r.total)} on ${r.asset_count} assets. It is recalculated as it is posted, and the month is then locked.`,
            okText: 'Post', onOk: () => act(() => post(`/depreciation/runs/${r.id}/post`), 'Posted'),
          })}>Post</Button>}
          {r.status === 'posted' && <Button danger onClick={() => modal.confirm({
            title: `Reverse ${label}?`, onCancel: () => { reason.current = ''; }, content: <Input placeholder="Reason" onChange={(e) => { reason.current = e.target.value; }} />,
            okText: 'Reverse', okButtonProps: { danger: true }, onOk: () => act(() => post(`/depreciation/runs/${r.id}/reverse`, { reason: reason.current }), 'Reversed'),
          })}>Reverse</Button>}
        </Space>
      )}>
      {show && <>
        <Descriptions size="small" column={2} items={[
          { label: 'Period', children: `${dayjs(r.period_start).format('DD MMM')} – ${dayjs(r.period_end).format('DD MMM YYYY')}` },
          { label: 'Depreciation', children: <b>{inr2(r.total)}</b> },
          { label: 'Assets', children: r.asset_count },
          { label: 'Calculated', children: `${dayjs(r.created_at).format('DD MMM YYYY HH:mm')} · ${r.created_by_name}` },
          ...(r.posted_at ? [{ label: 'Posted', children: `${dayjs(r.posted_at).format('DD MMM YYYY HH:mm')} · ${r.posted_by_name}` }] : []),
          ...(r.reversed_at ? [{ label: 'Reversed', children: `${dayjs(r.reversed_at).format('DD MMM YYYY HH:mm')} · ${r.reversed_by_name}: ${r.reverse_reason}` }] : []),
        ]} />
        {r.warnings.length > 0 && (
          <Alert type="warning" style={{ margin: '12px 0' }} title={`${r.warnings.length} assets need attention`} description={
            <div style={{ maxHeight: 140, overflow: 'auto' }}>{r.warnings.map((w: any) => <div key={w.asset_id}><Link to={`/assets/${w.asset_id}`}>{w.asset_no}</Link> {w.name}: {w.warning}</div>)}</div>
          } />
        )}
        <Tabs items={[
          { key: 'cat', label: 'By category', children: (
            <Table size="small" rowKey="category_name" dataSource={r.by_category} pagination={false} columns={[
              { title: 'Category', dataIndex: 'category_name' }, { title: 'Assets', dataIndex: 'assets', align: 'right' },
              { title: 'Depreciation', dataIndex: 'amount', align: 'right', render: (v) => inr2(v) },
            ]} />
          ) },
          { key: 'assets', label: `Assets (${r.entries.length})`, children: (
            <Table size="small" rowKey="id" dataSource={r.entries} pagination={{ pageSize: 20, hideOnSinglePage: true }} columns={[
              { title: 'Asset', render: (e: any) => <><Link to={`/assets/${e.asset_id}`}>{e.asset_no}</Link><div className="muted" style={{ fontSize: 12 }}>{e.name}</div></> },
              { title: 'Category', dataIndex: 'category_name', responsive: ['lg'] },
              { title: 'Method', dataIndex: 'method', render: (m) => DEP_METHOD[m] ?? m, responsive: ['lg'] },
              { title: 'Charge', dataIndex: 'amount', align: 'right', render: (v) => <span style={{ color: v < 0 ? '#B8324B' : undefined }}>{inr2(v)}</span> },
              { title: 'Book value after', dataIndex: 'book_after', align: 'right', render: (v) => money(v) },
            ]} />
          ) },
          { key: 'journal', label: 'Journal', children: (
            <>
              <Space wrap style={{ marginBottom: 12 }}>
                <Button size="small" icon={<DownloadOutlined />} onClick={() => download(`/depreciation/runs/${r.id}/journal?format=csv`, 'journal.csv').catch((e) => message.error(errorText(e)))}>CSV</Button>
                <Button size="small" icon={<DownloadOutlined />} onClick={() => download(`/depreciation/runs/${r.id}/journal?format=sap`, 'journal-sap.csv').catch((e) => message.error(errorText(e)))}>SAP layout</Button>
                <Button size="small" icon={<DownloadOutlined />} onClick={() => download(`/depreciation/runs/${r.id}/journal?format=erpnext`, 'journal-erpnext.csv').catch((e) => message.error(errorText(e)))}>ERPNext layout</Button>
                {r.journal.balanced ? <Tag color="green">Balanced</Tag> : <Tag color="red">Does not balance</Tag>}
              </Space>
              <Table size="small" rowKey={(_, i) => String(i)} dataSource={r.journal.lines} pagination={false} scroll={{ x: 640 }}
                summary={() => (
                  <Table.Summary.Row>
                    <Table.Summary.Cell index={0} colSpan={2}><b>Total</b></Table.Summary.Cell>
                    <Table.Summary.Cell index={2} align="right"><b>{inr2(r.journal.total_debit)}</b></Table.Summary.Cell>
                    <Table.Summary.Cell index={3} align="right"><b>{inr2(r.journal.total_credit)}</b></Table.Summary.Cell>
                    <Table.Summary.Cell index={4} />
                  </Table.Summary.Row>
                )}
                columns={[
                  { title: 'Account', dataIndex: 'account' }, { title: 'Cost centre', dataIndex: 'cost_center' },
                  { title: 'Debit', dataIndex: 'debit', align: 'right', render: (v) => (v ? inr2(v) : '') },
                  { title: 'Credit', dataIndex: 'credit', align: 'right', render: (v) => (v ? inr2(v) : '') },
                  { title: 'Text', dataIndex: 'text' },
                ]} />
            </>
          ) },
          { key: 'erp', label: 'Send to ERP', children: (
            <>
              {r.status !== 'posted' && <Alert type="info" title="Post the run first; only posted journals are sent." style={{ marginBottom: 12 }} />}
              {manage && r.status === 'posted' && (
                <Space wrap style={{ marginBottom: 12 }}>
                  {(['sap', 'erpnext'] as const).map((t) => {
                    const cfg = integrations?.[t];
                    const ready = cfg?.enabled && !integrations?.status?.[t];
                    return (
                      <Button key={t} icon={<SendOutlined />} disabled={!ready} onClick={() => act(() => post(`/depreciation/runs/${r.id}/send`, { target: t }), `Queued for ${TARGET[t]}`)}
                        title={ready ? undefined : `Set up ${TARGET[t]} in Settings › Integrations`}>Send to {TARGET[t]}</Button>
                    );
                  })}
                  <Link to="/settings/integrations">Integration settings</Link>
                </Space>
              )}
              <Table size="small" rowKey="id" dataSource={r.exports} pagination={false} locale={{ emptyText: 'Not sent yet' }} columns={[
                { title: 'To', dataIndex: 'target', render: (t) => TARGET[t] },
                { title: 'Status', dataIndex: 'status', render: (s) => <Tag color={EXPORT_STATUS[s]}>{s}</Tag> },
                { title: 'Reference / error', render: (x: any) => x.external_ref ?? <Typography.Text type="danger">{x.last_error}</Typography.Text> },
                { title: 'Attempts', dataIndex: 'attempts', align: 'right' },
                { title: '', render: (x: any) => (manage && x.status === 'failed' ? <Button size="small" onClick={() => act(() => post(`/journal-exports/${x.id}/retry`), 'Retrying')}>Retry</Button> : null) },
              ]} />
              <Button size="small" style={{ marginTop: 8 }} onClick={() => get(`/depreciation/runs/${r.id}`).then(() => reload())}>Refresh</Button>
            </>
          ) },
        ]} />
      </>}
    </Drawer>
  );
}
