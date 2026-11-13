import { useMemo, useState } from 'react';
import { App, Button, Card, Input, Modal, Select, Space, Table, TreeSelect, Typography, Upload, Alert, Checkbox } from 'antd';
import { PlusOutlined, UploadOutlined, PrinterOutlined, DownloadOutlined } from '@ant-design/icons';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import Papa from 'papaparse';
import { useAuth } from '../auth';
import { useGet, categoryTree, locationTree } from '../hooks';
import { can, errorText, money, post, STATUS, type FieldSpec } from '../api';
import { StatusTag } from '../components/StatusTag';

export function AssetsPage() {
  const { user } = useAuth();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<string[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const cats = useGet<any[]>('/categories').data;
  const locs = useGet<any[]>('/locations').data;
  const catId = params.get('category_id');
  const cat = useGet<any>(catId ? `/categories/${catId}` : null).data;
  const searchable: FieldSpec[] = catId && cat?.id === catId ? cat.template.fields.filter((f: FieldSpec) => f.searchable) : [];

  const qs = new URLSearchParams(params);
  if (!qs.get('page_size')) qs.set('page_size', '25');
  const { data, loading, reload } = useGet<any>(`/assets?${qs}`);

  const set = (k: string, v?: string | null) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v); else p.delete(k);
    if (k !== 'page') p.delete('page');
    if (k === 'category_id') [...p.keys()].filter((x) => x.startsWith('attr.')).forEach((x) => p.delete(x));
    setParams(p);
  };

  return (
    <>
      <div className="page-head">
        <h2>Assets</h2>
        <Space wrap>
          {selected.length > 0 && <Button icon={<PrinterOutlined />} onClick={() => window.open(`/labels?ids=${selected.join(',')}`, '_blank')}>Print {selected.length} labels</Button>}
          {can.writeAssets(user?.role) && <Button icon={<UploadOutlined />} onClick={() => setImportOpen(true)}>Import CSV</Button>}
          {can.writeAssets(user?.role) && <Button type="primary" icon={<PlusOutlined />} onClick={() => nav('/assets/new' + (catId ? `?category_id=${catId}` : ''))}>New asset</Button>}
        </Space>
      </div>
      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <Input.Search allowClear placeholder="Search name, number, tag, any field" defaultValue={params.get('q') ?? ''} style={{ width: 300 }} onSearch={(v) => set('q', v)} />
          <TreeSelect allowClear placeholder="Category" style={{ width: 220 }} treeData={categoryTree(cats)} value={catId ?? undefined} onChange={(v) => set('category_id', v)} treeDefaultExpandAll />
          <Select allowClear placeholder="Status" style={{ width: 180 }} value={params.get('status') ?? undefined} onChange={(v) => set('status', v)}
            options={Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label }))} />
          <TreeSelect allowClear placeholder="Location" style={{ width: 220 }} treeData={locationTree(locs)} value={params.get('location_id') ?? undefined} onChange={(v) => set('location_id', v)} treeDefaultExpandAll />
          {searchable.map((f) => f.type === 'select'
            ? <Select key={f.key} allowClear placeholder={f.label} style={{ width: 170 }} value={params.get(`attr.${f.key}`) ?? undefined}
                onChange={(v) => set(`attr.${f.key}`, v)} options={f.options!.map((o) => ({ value: o, label: o }))} />
            : <Input.Search key={f.key} allowClear placeholder={f.label} style={{ width: 190 }} defaultValue={params.get(`attr.${f.key}`) ?? ''} onSearch={(v) => set(`attr.${f.key}`, v)} />)}
          {!params.get('status') && <Checkbox checked={params.get('include_disposed') === 'true'} onChange={(e) => set('include_disposed', e.target.checked ? 'true' : null)}>Include disposed</Checkbox>}
        </Space>
      </Card>
      <Table
        rowKey="id" loading={loading} dataSource={data?.rows} size="middle"
        rowSelection={{ selectedRowKeys: selected, onChange: (k) => setSelected(k as string[]), preserveSelectedRowKeys: true }}
        onChange={(_p, _f, s: any) => { const p = new URLSearchParams(params); if (s.order) { p.set('sort', s.field); p.set('order', s.order === 'ascend' ? 'asc' : 'desc'); } else { p.delete('sort'); p.delete('order'); } setParams(p); }}
        pagination={{
          current: data?.page, pageSize: data?.page_size, total: data?.total, showSizeChanger: true,
          showTotal: (t) => `${t} assets · ${money(data?.total_cost)}`,
          onChange: (page, size) => { const p = new URLSearchParams(params); p.set('page', String(page)); p.set('page_size', String(size)); setParams(p); },
        }}
        columns={[
          { title: 'Asset no.', dataIndex: 'asset_no', sorter: true, render: (v, r: any) => <Link to={`/assets/${r.id}`}>{v}</Link> },
          { title: 'Name', dataIndex: 'name', sorter: true },
          { title: 'Category', dataIndex: 'category_name', sorter: true },
          { title: 'Key detail', render: (r: any) => <Typography.Text type="secondary">{keyDetail(r)}</Typography.Text> },
          { title: 'Status', dataIndex: 'status', sorter: true, render: (s) => <StatusTag status={s} /> },
          { title: 'Location', dataIndex: 'location_name' },
          { title: 'Custodian', render: (r: any) => r.custodian_name ?? r.department_name },
          { title: 'Cost', dataIndex: 'cost', sorter: true, align: 'right', render: (v, r: any) => money(v, r.currency) },
        ]}
      />
      <ImportModal open={importOpen} onClose={() => setImportOpen(false)} onDone={() => { setImportOpen(false); reload(); }} cats={cats} defaultCategory={catId} />
    </>
  );
}

/** The one attribute people recognise an asset by, per category. */
function keyDetail(r: any) {
  const a = r.attributes ?? {};
  return a.registration_no ?? a.serial_no ?? a.survey_no ?? a.product ?? a.hostname ?? a.item_type ?? a.cabin_type ?? a.address ?? '';
}

function ImportModal({ open, onClose, onDone, cats, defaultCategory }: { open: boolean; onClose: () => void; onDone: () => void; cats?: any[]; defaultCategory: string | null }) {
  const { message } = App.useApp();
  const [catId, setCatId] = useState<string | undefined>(defaultCategory ?? undefined);
  const [rows, setRows] = useState<any[]>([]);
  const [fileName, setFileName] = useState('');
  const [result, setResult] = useState<any>();
  const [busy, setBusy] = useState(false);
  const cat = useGet<any>(catId ? `/categories/${catId}` : null).data;
  const headers = useMemo(() => ['name', 'location_code', 'department_code', 'acquisition_date', 'cost', 'vendor', 'po_number', 'invoice_number',
    'warranty_expiry', 'rfid_epc', ...(cat?.template.fields ?? []).map((f: FieldSpec) => f.key)], [cat]);

  const downloadTemplate = () => {
    const blob = new Blob([headers.join(',') + '\n'], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `import-${cat.code}.csv`;
    a.click();
  };
  const run = async (dry: boolean) => {
    setBusy(true);
    try {
      const r = await post('/assets/import', { category_id: catId, rows, dry_run: dry });
      setResult(r);
      if (!dry) { message.success(`${r.saved} assets imported`); setRows([]); setResult(undefined); onDone(); }
    } catch (e: any) {
      if (e.body?.errors) setResult(e.body); else setResult({ errors: [{ row: '-', messages: [errorText(e)] }] });
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onCancel={onClose} title="Import assets from CSV" width={720} footer={[
      <Button key="c" onClick={onClose}>Close</Button>,
      <Button key="v" disabled={!rows.length || !catId} loading={busy} onClick={() => run(true)}>Check</Button>,
      <Button key="i" type="primary" disabled={!rows.length || !catId || !result || result.errors?.length} loading={busy} onClick={() => run(false)}>Import {rows.length} rows</Button>,
    ]}>
      <Space orientation="vertical" style={{ width: '100%' }}>
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          One category per file. Download the template, fill one row per asset, then upload. Use location and department codes.
          Dates as YYYY-MM-DD; multiple choices separated by ";"; GPS as "lat,lng". Nothing is saved unless every row is valid.
        </Typography.Paragraph>
        <Space>
          <TreeSelect placeholder="Category" style={{ width: 260 }} treeData={categoryTree(cats)} value={catId} onChange={(v) => { setCatId(v); setResult(undefined); }} treeDefaultExpandAll />
          <Button icon={<DownloadOutlined />} disabled={!cat} onClick={downloadTemplate}>Template</Button>
          <Upload accept=".csv" showUploadList={false} beforeUpload={(file) => {
            Papa.parse(file, { header: true, skipEmptyLines: true, complete: (r) => { setRows(r.data as any[]); setFileName(file.name); setResult(undefined); } });
            return false;
          }}><Button icon={<UploadOutlined />}>Choose CSV</Button></Upload>
        </Space>
        {fileName && <Typography.Text>{fileName}: {rows.length} rows</Typography.Text>}
        {result && !result.errors?.length && <Alert type="success" title={`All ${result.valid} rows are valid. Click Import to save them.`} />}
        {result?.errors?.length > 0 && (
          <Alert type="error" title={`${result.errors.length} rows have problems; nothing was saved`} description={
            <div style={{ maxHeight: 240, overflow: 'auto' }}>
              {result.errors.slice(0, 100).map((e: any) => <div key={e.row}>Row {e.row}: {e.messages.join('; ')}</div>)}
            </div>
          } />
        )}
      </Space>
    </Modal>
  );
}
