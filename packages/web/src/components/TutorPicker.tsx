import { useEffect, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import type { AgentConfigProfileView, StudyOverview } from '@agenthub/shared';
import { api } from '../api';
import { Button, Input, Modal } from './ui/primitives';

export function TutorPicker({ workspaceId, overview, close, onSelect }: {
  workspaceId: string;
  overview: StudyOverview;
  close: () => void;
  onSelect: (next: StudyOverview) => void;
}) {
  const [profiles, setProfiles] = useState<AgentConfigProfileView[]>([]);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  useEffect(() => {
    let stale = false;
    void api.listAgentProfiles().then(({ profiles }) => {
      if (stale) return;
      const options = profiles.filter(p => p.baseUrl && p.model);
      setProfiles(options);
      if (!options.length && !overview.defaultTutor) setAdding(true);
    }).catch(e => { if (!stale) setError(e.message); });
    return () => { stale = true; };
  }, [overview.defaultTutor]);

  const choose = async (id?: string | null) => {
    setBusy(true);
    setError('');
    try {
      if (id === undefined) {
        const { profile } = await api.saveAgentProfile({
          name: '学习导师 · ' + model.trim(), agent: 'study', baseUrl: baseUrl.trim(),
          model: model.trim(), apiKey: apiKey.trim(),
        });
        id = profile.id;
      }
      onSelect((await api.setTutor(workspaceId, id)).progress);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <Modal open onClose={close} title="选择 AI 导师" maxWidth="max-w-md">
      <div className="space-y-2">
        {(overview.defaultTutor || overview.tutorProfileId) && (
          <Button className="w-full justify-between" disabled={busy} onClick={() => void choose(null)}>
            <span className="truncate">{overview.defaultTutor ? '默认导师 · ' + overview.defaultTutor : '仅本地练习'}</span>
            {!overview.tutorProfileId && <Check className="h-4 w-4 text-sky-400" />}
          </Button>
        )}
        {profiles.map(p => (
          <Button key={p.id} className="h-auto w-full justify-between py-2 text-left" disabled={busy}
            title={p.baseUrl} onClick={() => void choose(p.id)}>
            <span className="min-w-0 space-y-1">
              <span className="block truncate">{p.name}</span>
              <span className="block truncate text-xs text-zinc-400">{p.model} · {p.baseUrl}</span>
            </span>
            {overview.tutorProfileId === p.id && <Check className="h-4 w-4 text-sky-400" />}
          </Button>
        ))}
        {!adding ? (
          <Button variant="ghost" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> 添加模型</Button>
        ) : (
          <form className="space-y-3 pt-1" onSubmit={e => { e.preventDefault(); void choose(); }}>
            <div className="text-xs font-medium text-zinc-400">Chat Completions</div>
            <Input type="url" required aria-label="接口地址" placeholder="接口地址（含 /v1）" value={baseUrl}
              onChange={e => setBaseUrl(e.target.value)} />
            <Input required maxLength={100} aria-label="模型名称" placeholder="模型名称" value={model} onChange={e => setModel(e.target.value)} />
            <Input type="password" aria-label="API Key" autoComplete="off" placeholder="API Key（可选）" value={apiKey}
              onChange={e => setApiKey(e.target.value)} />
            <Button type="submit" className="w-full" variant="primary" disabled={busy || !model.trim() || !baseUrl.trim()}>
              保存到 Ovis 并选用
            </Button>
          </form>
        )}
        {error && <div role="alert" className="text-sm text-red-400">{error}</div>}
      </div>
    </Modal>
  );
}
