import { useEffect, useState } from 'react';
import { Check, Eye, EyeOff, Loader2, RefreshCw, Search, ShieldCheck, Trash2 } from 'lucide-react';
import type { AgentConfigData, AgentType, ModelOption, NodeRecord } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { AgentIcon } from './AgentIcon';
import { Button, Input, Modal } from './ui/primitives';

const AGENT_NAMES: Record<AgentType, string> = {
  claude: 'Claude Code',
  codex: 'Codex CLI',
  penguin: 'Penguin',
  agy: 'Antigravity',
};

const CODEX_WIRE_OPTIONS = ['responses', 'chat'] as const;
const CODEX_EFFORT_OPTIONS = [
  { id: '', label: '默认' },
  { id: 'low', label: 'low' },
  { id: 'medium', label: 'medium' },
  { id: 'high', label: 'high' },
  { id: 'xhigh', label: 'xhigh' },
] as const;

const PENGUIN_CLIENT_OPTIONS = [
  'openai-responses',
  'openai-chat',
  'ant-messages',
  'google-genai',
  'mmsp',
] as const;

export function AgentConfigModal({
  node,
  agent,
  open,
  onClose,
}: {
  node: NodeRecord | null;
  agent: AgentType | null;
  open: boolean;
  onClose: () => void;
}) {
  const { invalidateNodeModels, showToast } = useAppStore();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [modelFetchError, setModelFetchError] = useState<string | null>(null);

  const [config, setConfig] = useState<AgentConfigData | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState('');

  // Claude specific
  const [sonnetModel, setSonnetModel] = useState('');
  const [opusModel, setOpusModel] = useState('');
  const [haikuModel, setHaikuModel] = useState('');

  // Codex specific
  const [provider, setProvider] = useState('custom');
  const [wireApi, setWireApi] = useState('responses');
  const [reasoningEffort, setReasoningEffort] = useState('');
  const [useExperimentalToken, setUseExperimentalToken] = useState(false);

  // Penguin specific
  const [clientType, setClientType] = useState('openai-chat');

  // Fetched models list
  const [fetchedModels, setFetchedModels] = useState<ModelOption[]>([]);
  const [fetchedFrom, setFetchedFrom] = useState('');
  const [modelFilter, setModelFilter] = useState('');

  useEffect(() => {
    if (!open || !node || !agent) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setError(null);
    setModelFetchError(null);
    setFetchedModels([]);
    setFetchedFrom('');
    setModelFilter('');
    setApiKey('');
    setClearApiKey(false);
    setShowKey(false);

    void api
      .getAgentConfig(node.id, agent)
      .then(({ config: cfg }) => {
        if (cancelled) return;
        setConfig(cfg);
        setBaseUrl(cfg.baseUrl || '');
        setModel(cfg.model || '');
        setSonnetModel(cfg.claudeModels?.sonnet || '');
        setOpusModel(cfg.claudeModels?.opus || '');
        setHaikuModel(cfg.claudeModels?.haiku || '');
        setProvider(cfg.provider || 'custom');
        setWireApi(cfg.wireApi || 'responses');
        setReasoningEffort(cfg.reasoningEffort || '');
        setUseExperimentalToken(Boolean(cfg.useExperimentalToken));
        setClientType(cfg.clientType || 'openai-chat');
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, node, agent, reloadSeq]);

  const handleSelectPenguinGroup = (groupName: string) => {
    setProvider(groupName);
    const g = config?.penguinGroups?.find((x) => x.name === groupName);
    if (g) {
      setBaseUrl(g.baseUrl);
      setClientType(g.clientType || 'openai-chat');
      setApiKey('');
      setClearApiKey(false);
      setFetchedModels([]);
      setModelFetchError(null);
      const gm = config?.penguinModels?.find((m) => m.provider === groupName);
      if (gm) setModel(gm.modelId);
    }
  };

  const handleFetchModels = async () => {
    if (!node || !agent) return;
    setFetchingModels(true);
    setModelFetchError(null);
    try {
      const res = await api.fetchAgentConfigModels(node.id, {
        agent,
        baseUrl: baseUrl.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
        provider: provider.trim() || undefined,
      });
      setFetchedModels(res.models);
      setFetchedFrom(res.sourceUrl);
      if (res.models.length > 0 && !model.trim()) {
        setModel(res.models[0].id);
      }
    } catch (err) {
      setModelFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!node || !agent || agent === 'agy') return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.updateAgentConfig(node.id, {
        agent,
        baseUrl: baseUrl.trim(),
        ...(clearApiKey
          ? { clearApiKey: true }
          : apiKey.trim()
            ? { apiKey: apiKey.trim() }
            : {}),
        model: model.trim(),
        ...(agent === 'claude'
          ? {
              apiKeyEnvKey: config?.apiKeyEnvKey,
              claudeModels: {
                sonnet: sonnetModel.trim(),
                opus: opusModel.trim(),
                haiku: haikuModel.trim(),
              },
            }
          : {}),
        ...(agent === 'codex'
          ? {
              provider: provider.trim() || 'custom',
              wireApi,
              reasoningEffort,
              useExperimentalToken,
            }
          : {}),
        ...(agent === 'penguin'
          ? {
              provider: provider.trim() || 'custom',
              clientType,
            }
          : {}),
      });
      setConfig(res.config);
      invalidateNodeModels(node.id, agent);
      showToast(`已保存 ${node.name} 的 ${AGENT_NAMES[agent]} 配置`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const activePenguinGroup = config?.penguinGroups?.find((g) => g.name === provider);
  const currentHasKey =
    agent === 'penguin'
      ? Boolean(activePenguinGroup?.hasApiKey)
      : Boolean(config?.hasApiKey);
  const currentKeyPreview =
    agent === 'penguin'
      ? activePenguinGroup?.apiKeyPreview || ''
      : config?.apiKeyPreview || '';

  const filteredModels = modelFilter.trim()
    ? fetchedModels.filter(
        (m) =>
          m.id.toLowerCase().includes(modelFilter.trim().toLowerCase()) ||
          m.label.toLowerCase().includes(modelFilter.trim().toLowerCase()),
      )
    : fetchedModels;

  const title = agent && node ? `${AGENT_NAMES[agent]} · ${node.name}` : 'Agent 配置';

  return (
    <Modal open={open} onClose={onClose} title={title} maxWidth="max-w-2xl">
      {!node || !agent ? null : loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
          <span>读取配置中...</span>
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-4">
          {loadError && (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-red-500/12 px-3 py-2 text-xs text-red-300">
              <span className="min-w-0 flex-1 break-words">读取配置失败：{loadError}</span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setReloadSeq((n) => n + 1)}
              >
                <RefreshCw className="h-3 w-3" /> 重试
              </Button>
            </div>
          )}

          {/* Header Meta Strip */}
          <div className="ovis-tonal-well flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2">
            <div className="flex items-center gap-2">
              <AgentIcon agent={agent} className="h-4 w-4" />
              <span className="font-mono-code text-[11.5px] text-zinc-300">
                {config?.configPath || agent}
              </span>
            </div>
            {currentHasKey && !clearApiKey && (
              <span className="font-mono-code inline-flex items-center gap-1.5 text-[11px] text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5" />
                {currentKeyPreview || '已配置'}
              </span>
            )}
          </div>

          {agent === 'agy' ? (
            <div className="space-y-3">
              <div className="ovis-tonal-well rounded-xl px-4 py-3 text-xs text-zinc-300">
                {config?.note || 'Google OAuth 认证'}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-300">可用模型</span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={fetchingModels}
                  onClick={() => void handleFetchModels()}
                >
                  {fetchingModels ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  获取模型
                </Button>
              </div>
              {modelFetchError && (
                <div className="rounded-xl bg-red-500/12 px-3 py-2 text-xs text-red-300">{modelFetchError}</div>
              )}
              {fetchedModels.length > 0 && (
                <div className="ovis-tonal-well max-h-56 overflow-y-auto rounded-xl p-2 space-y-1">
                  {fetchedModels.map((m) => (
                    <div key={m.id} className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs">
                      <span className="font-medium text-zinc-200">{m.label}</span>
                      <span className="font-mono-code text-[11px] text-zinc-500">{m.id}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex justify-end pt-2 border-t border-white/[0.06]">
                <Button type="button" variant="secondary" onClick={onClose}>
                  关闭
                </Button>
              </div>
            </div>
          ) : (
            <>
              {/* Penguin Group Quick Switcher */}
              {agent === 'penguin' && config?.penguinGroups && config.penguinGroups.length > 0 && (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-300">Provider 分组</label>
                  <div className="flex flex-wrap gap-1.5">
                    {config.penguinGroups.map((g) => (
                      <button
                        key={g.name}
                        type="button"
                        onClick={() => handleSelectPenguinGroup(g.name)}
                        className={`font-mono-code rounded-lg px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer ${
                          provider === g.name
                            ? 'ovis-active-chip font-medium'
                            : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                        }`}
                      >
                        {g.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Provider & Wire API for Codex */}
              {agent === 'codex' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-zinc-300">Provider 名称</label>
                    <Input
                      className="font-mono-code"
                      value={provider}
                      onChange={(e) => setProvider(e.target.value)}
                      placeholder="custom"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-zinc-300">接口协议 (wire_api)</label>
                    <div className="ovis-tonal-well inline-flex h-9.5 w-full items-center gap-1 rounded-xl p-1">
                      {CODEX_WIRE_OPTIONS.map((w) => (
                        <button
                          key={w}
                          type="button"
                          onClick={() => setWireApi(w)}
                          className={`font-mono-code flex-1 rounded-lg py-1 text-xs transition-colors cursor-pointer ${
                            wireApi === w ? 'ovis-active-chip font-medium' : 'text-zinc-400 hover:text-zinc-100'
                          }`}
                        >
                          {w}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Penguin Provider Name & Client Type */}
              {agent === 'penguin' && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-zinc-300">分组标识 (--provider)</label>
                    <Input
                      className="font-mono-code"
                      value={provider}
                      onChange={(e) => setProvider(e.target.value)}
                      placeholder="custom"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-zinc-300">协议类型 (client_type)</label>
                    <div className="flex flex-wrap gap-1.5">
                      {PENGUIN_CLIENT_OPTIONS.map((ct) => (
                        <button
                          key={ct}
                          type="button"
                          onClick={() => setClientType(ct)}
                          className={`font-mono-code rounded-lg px-2.5 py-1 text-[11px] transition-colors cursor-pointer ${
                            clientType === ct
                              ? 'ovis-active-chip font-medium'
                              : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                          }`}
                        >
                          {ct}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Base URL */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">Base URL</label>
                <Input
                  className="font-mono-code"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={agent === 'claude' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'}
                />
              </div>

              {/* API Key */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-zinc-300">API Key</label>
                  {currentHasKey && (
                    <button
                      type="button"
                      onClick={() => {
                        setClearApiKey((v) => !v);
                        setApiKey('');
                      }}
                      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
                        clearApiKey
                          ? 'bg-red-500/15 text-red-300'
                          : 'text-zinc-500 hover:text-red-400'
                      }`}
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{clearApiKey ? '将清除旧 Key（点击撤销）' : '清除现有 Key'}</span>
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Input
                    type={showKey ? 'text' : 'password'}
                    disabled={clearApiKey}
                    className="font-mono-code pr-10"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={
                      clearApiKey
                        ? '保存后将移除现有 API Key'
                        : currentHasKey
                          ? `已配置 ${currentKeyPreview}（留空保持不变）`
                          : 'sk-...'
                    }
                  />
                  <button
                    type="button"
                    aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                  >
                    {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>

                {/* cc-switch Codex Auth Strategy */}
                {agent === 'codex' && (
                  <div className="ovis-tonal-well flex flex-wrap items-center gap-1 rounded-xl p-1 mt-1.5">
                    <button
                      type="button"
                      onClick={() => setUseExperimentalToken(true)}
                      className={`flex-1 rounded-lg px-2.5 py-1.5 text-[11.5px] transition-colors cursor-pointer whitespace-nowrap ${
                        useExperimentalToken ? 'ovis-active-chip font-medium' : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      写入 config.toml（保留官方登录）
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseExperimentalToken(false)}
                      className={`flex-1 rounded-lg px-2.5 py-1.5 text-[11.5px] transition-colors cursor-pointer whitespace-nowrap ${
                        !useExperimentalToken ? 'ovis-active-chip font-medium' : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      写入 auth.json (OPENAI_API_KEY)
                    </button>
                  </div>
                )}
              </div>

              {/* Default Model + Fetch Models */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">默认模型</label>
                <div className="flex items-center gap-2">
                  <Input
                    className="font-mono-code min-w-0 flex-1"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder={agent === 'claude' ? 'claude-sonnet-4-6' : '输入或获取模型 ID'}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={fetchingModels}
                    onClick={() => void handleFetchModels()}
                    className="h-9.5"
                  >
                    {fetchingModels ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>获取模型</span>
                  </Button>
                </div>

                {modelFetchError && (
                  <div className="rounded-xl bg-red-500/12 px-3 py-2 text-xs text-red-300">
                    {modelFetchError}
                  </div>
                )}

                {fetchedModels.length > 0 && (
                  <div className="ovis-tonal-well space-y-2 rounded-xl p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-code truncate text-[11px] text-zinc-500">
                        {fetchedModels.length} 个模型 · {fetchedFrom}
                      </span>
                      {fetchedModels.length > 8 && (
                        <div className="relative w-40 shrink-0">
                          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-zinc-500" />
                          <Input
                            className="h-7 pl-6 pr-2 text-[11px]"
                            value={modelFilter}
                            onChange={(e) => setModelFilter(e.target.value)}
                            placeholder="筛选..."
                          />
                        </div>
                      )}
                    </div>
                    <div className="max-h-40 space-y-0.5 overflow-y-auto pr-0.5">
                      {filteredModels.map((m) => {
                        const selected = model.trim() === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setModel(m.id)}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                              selected ? 'ovis-active-row font-medium' : 'text-zinc-300 hover:bg-white/[0.06]'
                            }`}
                          >
                            <span className="font-mono-code truncate">{m.id}</span>
                            {selected && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Codex Reasoning Effort */}
              {agent === 'codex' && (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-300">推理强度 (model_reasoning_effort)</label>
                  <div className="ovis-tonal-well grid grid-cols-5 gap-1 rounded-xl p-1">
                    {CODEX_EFFORT_OPTIONS.map((opt) => (
                      <button
                        key={opt.id || 'default'}
                        type="button"
                        onClick={() => setReasoningEffort(opt.id)}
                        className={`font-mono-code rounded-lg py-1.5 text-[11.5px] transition-colors cursor-pointer ${
                          reasoningEffort === opt.id
                            ? 'ovis-active-chip font-medium'
                            : 'text-zinc-400 hover:text-zinc-100'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Claude Model Slot Mapping (cc-switch style) */}
              {agent === 'claude' && (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-zinc-500">Sonnet 默认</label>
                    <Input
                      className="font-mono-code h-8 text-xs"
                      value={sonnetModel}
                      onChange={(e) => setSonnetModel(e.target.value)}
                      placeholder="选填"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-zinc-500">Opus 默认</label>
                    <Input
                      className="font-mono-code h-8 text-xs"
                      value={opusModel}
                      onChange={(e) => setOpusModel(e.target.value)}
                      placeholder="选填"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-zinc-500">Haiku 默认</label>
                    <Input
                      className="font-mono-code h-8 text-xs"
                      value={haikuModel}
                      onChange={(e) => setHaikuModel(e.target.value)}
                      placeholder="选填"
                    />
                  </div>
                </div>
              )}

              {error && (
                <div className="rounded-xl bg-red-500/12 px-3 py-2 text-xs text-red-300">{error}</div>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-white/[0.06] pt-3">
                <Button type="button" variant="ghost" onClick={onClose}>
                  取消
                </Button>
                <Button type="submit" variant="primary" disabled={saving}>
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{saving ? '保存中...' : '保存配置'}</span>
                </Button>
              </div>
            </>
          )}
        </form>
      )}
    </Modal>
  );
}
