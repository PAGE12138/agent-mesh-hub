import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AgentConfigData,
  AgentConfigProfileView,
  AgentType,
  ModelOption,
  NodeRecord,
} from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { AgentIcon } from './AgentIcon';
import { Button, Input, Modal } from './ui/primitives';

const BUILTIN_AGENTS: { id: AgentType; label: string }[] = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex CLI' },
  { id: 'penguin', label: 'Penguin' },
  { id: 'agy', label: 'Antigravity' },
];

const AGENT_NAMES: Record<string, string> = {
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

function stripOneM(model: string): string {
  return String(model || '').trim().replace(/\[1m\]$/i, '').trim();
}

function hasOneM(model: string): boolean {
  return /\[1m\]$/i.test(String(model || '').trim());
}

function normalizeUrlForAgent(raw: string, agent: string): { value: string; error?: string } {
  const base = raw.trim().replace(/\/+$/, '');
  if (!base) return { value: '' };
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return { value: raw, error: 'Base URL 必须是完整的 http:// 或 https:// 地址' };
  }
  if (!['http:', 'https:'].includes(url.protocol) || !/^https?:\/\//i.test(base)) {
    return { value: raw, error: 'Base URL 仅支持 HTTP 或 HTTPS' };
  }
  if (url.username || url.password || url.search || url.hash || /[?#]/.test(base)) {
    return { value: raw, error: 'Base URL 不能包含用户名、密码、查询参数或片段' };
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  if (agent === 'claude' && pathname.endsWith('/v1')) {
    return { value: base.replace(/(?:\/v1)+$/, '') };
  }
  if (agent === 'codex' && !pathname.endsWith('/v1')) {
    return { value: `${base}/v1` };
  }
  return { value: base };
}

function isKnownAgentType(a: string): a is AgentType {
  return a === 'claude' || a === 'codex' || a === 'penguin' || a === 'agy';
}

function SlotModelCombobox({
  label,
  value,
  placeholder,
  favorites,
  models,
  fetching,
  defaultOneM,
  alignRight = false,
  onFetchModels,
  onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  favorites: string[];
  models: ModelOption[];
  fetching: boolean;
  defaultOneM: boolean;
  alignRight?: boolean;
  onFetchModels: () => void;
  onChange: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [appendOneM, setAppendOneM] = useState(defaultOneM);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setAppendOneM(defaultOneM);
  }, [defaultOneM]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const candidates = useMemo(() => {
    const seen = new Set<string>();
    const favItems: { id: string; group: 'fav' }[] = [];
    const modelItems: { id: string; group: 'api' }[] = [];
    for (const f of favorites) {
      const base = stripOneM(f);
      if (!base || seen.has(base)) continue;
      seen.add(base);
      favItems.push({ id: base, group: 'fav' });
    }
    for (const m of models) {
      const base = stripOneM(m.id);
      if (!base || seen.has(base)) continue;
      seen.add(base);
      modelItems.push({ id: base, group: 'api' });
    }
    const q = query.trim().toLowerCase();
    const filterFn = (item: { id: string }) => !q || item.id.toLowerCase().includes(q);
    return {
      favs: favItems.filter(filterFn),
      apis: modelItems.filter(filterFn),
      totalRaw: favItems.length + modelItems.length,
    };
  }, [favorites, models, query]);

  const pick = (baseId: string) => {
    const clean = stripOneM(baseId);
    onChange(appendOneM && clean ? `${clean}[1m]` : clean);
    setOpen(false);
    setQuery('');
  };

  const currentBase = stripOneM(value);

  return (
    <div ref={boxRef} className="relative space-y-1">
      <label className="text-[11px] font-medium text-zinc-400">{label}</label>
      <div className="relative">
        <Input
          className="font-mono-code h-8 pr-11 text-xs"
          value={value}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            onChange(e.target.value);
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && open) {
              e.stopPropagation();
              setOpen(false);
            }
          }}
          placeholder={placeholder}
        />
        <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
          {value && (
            <button
              type="button"
              aria-label={`清空 ${label}`}
              onClick={() => {
                onChange('');
                setQuery('');
              }}
              className="rounded p-0.5 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            aria-label={`选择 ${label} 模型`}
            onClick={() => {
              setQuery('');
              setOpen((v) => !v);
            }}
            className="rounded p-0.5 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
          >
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {open && (
        <div
          className={`ovis-pop-panel absolute bottom-full z-50 mb-1.5 w-64 max-w-[calc(100vw-3rem)] overflow-hidden rounded-xl p-1.5 ${
            alignRight ? 'right-0' : 'left-0'
          }`}
        >
          <div className="mb-1 flex items-center justify-between gap-1.5 border-b border-white/[0.06] px-1.5 pb-1.5">
            <button
              type="button"
              onClick={() => setAppendOneM((v) => !v)}
              className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer ${
                appendOneM
                  ? 'bg-sky-400/15 text-sky-400'
                  : 'text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${appendOneM ? 'bg-sky-400' : 'bg-zinc-600'}`} />
              <span>附加 [1m]</span>
            </button>
            <button
              type="button"
              disabled={fetching}
              onClick={onFetchModels}
              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
            >
              {fetching ? <Loader2 className="h-2.5 w-2.5 animate-spin text-sky-400" /> : <RefreshCw className="h-2.5 w-2.5" />}
              <span>{models.length > 0 ? '刷新' : '获取模型'}</span>
            </button>
          </div>

          <div className="max-h-48 space-y-0.5 overflow-y-auto pr-0.5">
            {candidates.totalRaw === 0 ? (
              <div className="px-2 py-3 text-center text-[11px] text-zinc-500">
                {fetching ? '正在获取模型...' : '暂无可选模型，点击右上角获取'}
              </div>
            ) : candidates.favs.length === 0 && candidates.apis.length === 0 ? (
              <div className="px-2 py-2.5 text-center text-[11px] text-zinc-500">无匹配模型，可直接输入</div>
            ) : (
              <>
                {candidates.favs.length > 0 && (
                  <>
                    <div className="px-2 pt-0.5 text-[10px] font-medium text-zinc-500">收藏模型</div>
                    {candidates.favs.map((item) => {
                      const active = currentBase === item.id;
                      return (
                        <button
                          key={`fav-${item.id}`}
                          type="button"
                          onClick={() => pick(item.id)}
                          className={`font-mono-code flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] transition-colors cursor-pointer ${
                            active ? 'ovis-active-row font-medium' : 'text-zinc-200 hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="truncate">{item.id}</span>
                          {active && <Check className="h-3 w-3 shrink-0 text-sky-400" />}
                        </button>
                      );
                    })}
                  </>
                )}
                {candidates.apis.length > 0 && (
                  <>
                    {candidates.favs.length > 0 && (
                      <div className="px-2 pt-1.5 text-[10px] font-medium text-zinc-500">接口模型</div>
                    )}
                    {candidates.apis.map((item) => {
                      const active = currentBase === item.id;
                      return (
                        <button
                          key={`api-${item.id}`}
                          type="button"
                          onClick={() => pick(item.id)}
                          className={`font-mono-code flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] transition-colors cursor-pointer ${
                            active ? 'ovis-active-row font-medium' : 'text-zinc-200 hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="truncate">{item.id}</span>
                          {active && <Check className="h-3 w-3 shrink-0 text-sky-400" />}
                        </button>
                      );
                    })}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function AgentConfigModal({
  node,
  agent: initialAgent,
  open,
  onClose,
}: {
  node: NodeRecord | null;
  agent: AgentType | null;
  open: boolean;
  onClose: () => void;
}) {
  const { modelsCache, agentConfigCache, agentProfilesCache, agentFetchedModelsCache } = useAppStore(useShallow(s => ({
    modelsCache: s.modelsCache, agentConfigCache: s.agentConfigCache, agentProfilesCache: s.agentProfilesCache,
    agentFetchedModelsCache: s.agentFetchedModelsCache,
  })));
  const {
    setAgentConfigCache,
    setAgentProfilesCache,
    setAgentFetchedModelsCache,
    invalidateNodeModels,
    showToast,
  } = useAppStore.getState();

  // Active selected Agent inside the modal (switchable via custom dropdown!)
  const [selectedAgent, setSelectedAgent] = useState<string>(initialAgent || 'claude');
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const agentMenuRef = useRef<HTMLDivElement | null>(null);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

  // Saved profiles & favorite models from Hub SQLite
  const [profiles, setProfiles] = useState<AgentConfigProfileView[]>(() => agentProfilesCache.profiles);
  const [favorites, setFavorites] = useState<Record<string, string[]>>(() => agentProfilesCache.favorites);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [profileName, setProfileName] = useState('');
  const [confirmDeleteProfile, setConfirmDeleteProfile] = useState(false);

  // Live remote config read from target server
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<'save' | 'apply' | 'snapshot' | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [modelFetchError, setModelFetchError] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  const [config, setConfig] = useState<AgentConfigData | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState('');
  const [oneM, setOneM] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Claude specific optional slot overrides
  const [sonnetModel, setSonnetModel] = useState('');
  const [opusModel, setOpusModel] = useState('');
  const [haikuModel, setHaikuModel] = useState('');
  const [claudeSlotsDirty, setClaudeSlotsDirty] = useState(false);

  // Codex specific
  const [provider, setProvider] = useState('custom');
  const [wireApi, setWireApi] = useState('responses');
  const [reasoningEffort, setReasoningEffort] = useState('');
  const [useExperimentalToken, setUseExperimentalToken] = useState(false);

  // Penguin specific
  const [clientType, setClientType] = useState('openai-chat');

  // Fetched models list (guarded against stale responses when switching agent/url)
  const [fetchedModels, setFetchedModels] = useState<ModelOption[]>([]);
  const [fetchedFrom, setFetchedFrom] = useState('');
  const [modelFilter, setModelFilter] = useState('');
  const fetchSeqRef = useRef(0);
  const skipNextRemoteFillRef = useRef(false);

  // Sync initialAgent when modal opens
  useEffect(() => {
    if (open && initialAgent) {
      setSelectedAgent(initialAgent);
      setSelectedProfileId('');
      setShowAdvanced(false);
      setConfirmDeleteProfile(false);
      setAgentMenuOpen(false);
      setProfileMenuOpen(false);
    }
  }, [open, initialAgent, node?.id]);

  // Close custom dropdowns on outside click
  useEffect(() => {
    if (!agentMenuOpen && !profileMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (agentMenuRef.current && !agentMenuRef.current.contains(e.target as Node)) {
        setAgentMenuOpen(false);
      }
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [agentMenuOpen, profileMenuOpen]);

  // Hydrate saved profiles & favorites immediately from cache, then refresh silently from Hub SQLite
  useEffect(() => {
    if (!open) return;
    if (agentProfilesCache.loaded) {
      setProfiles(agentProfilesCache.profiles);
      setFavorites(agentProfilesCache.favorites);
    }
    let cancelled = false;
    void api
      .listAgentProfiles()
      .then((res) => {
        if (cancelled) return;
        const nextProfiles = res.profiles || [];
        const nextFavs = res.favorites || {};
        setProfiles(nextProfiles);
        setFavorites(nextFavs);
        setAgentProfilesCache(nextProfiles, nextFavs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Track whether user explicitly clicked Refresh or edited the form
  const forceReloadRef = useRef(false);
  const formDirtyRef = useRef(false);

  const hydrateFormFromConfig = (cfg: AgentConfigData, targetNode: NodeRecord, ag: string) => {
    const liveUrl = cfg.baseUrl || '';
    const liveModel = cfg.model || '';
    const liveOneM = ag === 'claude' ? Boolean(cfg.oneM || hasOneM(liveModel)) : false;
    const cleanLiveModel = ag === 'claude' ? stripOneM(liveModel) : liveModel;

    setBaseUrl(liveUrl);
    setModel(cleanLiveModel);
    setOneM(liveOneM);
    setApiKey('');
    setClearApiKey(false);
    setShowKey(false);
    setSonnetModel('');
    setOpusModel(cfg.claudeModels?.opus || '');
    setHaikuModel(cfg.claudeModels?.haiku || '');
    setClaudeSlotsDirty(false);
    setProvider(cfg.provider || 'custom');
    setWireApi(cfg.wireApi || 'responses');
    setReasoningEffort(cfg.reasoningEffort || '');
    setUseExperimentalToken(Boolean(cfg.useExperimentalToken));
    setClientType(cfg.clientType || 'openai-chat');
    setProfileName(`${targetNode.name} · ${AGENT_NAMES[ag] || ag}`);

    const fmKey = `${targetNode.id}:${ag}:${liveUrl.trim().replace(/\/+$/, '')}`;
    const cachedFm = agentFetchedModelsCache[fmKey];
    if (cachedFm) {
      setFetchedModels(cachedFm.models);
      setFetchedFrom(cachedFm.sourceUrl);
    }
  };

  // Load remote config: instant 0ms hit from persistent cache; only hit SSH on cache miss or explicit Refresh!
  useEffect(() => {
    if (!open || !node || !selectedAgent) return;
    if (!isKnownAgentType(selectedAgent)) {
      setConfig(null);
      setLoading(false);
      return;
    }

    const cacheKey = `${node.id}:${selectedAgent}`;
    const cached = agentConfigCache[cacheKey];
    const force = forceReloadRef.current;
    forceReloadRef.current = false;

    setLoadError(null);
    setError(null);
    setUrlError(null);
    setModelFetchError(null);
    setModelFilter('');
    fetchSeqRef.current += 1;

    let cancelled = false;
    formDirtyRef.current = false;
    const hadCache = Boolean(cached && !force);

    if (hadCache && cached) {
      // 0ms instant render from cache (zero spinner!)
      setConfig(cached.config);
      setLoading(false);
      if (skipNextRemoteFillRef.current) {
        skipNextRemoteFillRef.current = false;
      } else {
        hydrateFormFromConfig(cached.config, node, selectedAgent);
      }
    } else {
      setLoading(true);
      if (!cached) {
        setFetchedModels([]);
        setFetchedFrom('');
      }
    }

    // Always silently revalidate in background so external edits on the server stay in sync,
    // without showing a spinner or overwriting fields the user already started typing in.
    void api
      .getAgentConfig(node.id, selectedAgent)
      .then(({ config: cfg }) => {
        if (cancelled) return;
        const prevJson = cached ? JSON.stringify(cached.config) : '';
        const nextJson = JSON.stringify(cfg);
        setConfig(cfg);
        setAgentConfigCache(node.id, selectedAgent, cfg);
        if (skipNextRemoteFillRef.current) {
          skipNextRemoteFillRef.current = false;
          return;
        }
        if (!hadCache || (prevJson !== nextJson && !formDirtyRef.current)) {
          hydrateFormFromConfig(cfg, node, selectedAgent);
        }
      })
      .catch((err) => {
        if (!cancelled && !hadCache) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled && !hadCache) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, node?.id, selectedAgent, reloadSeq]);

  // Match live remote config against saved profiles
  const matchedLiveProfile = useMemo(() => {
    if (!config) return null;
    const normU = (u: string) => u.trim().replace(/\/+$/, '').toLowerCase();
    return (
      profiles.find(
        (p) =>
          p.agent === selectedAgent &&
          normU(p.baseUrl) === normU(config.baseUrl) &&
          stripOneM(p.model) === stripOneM(config.model) &&
          (selectedAgent !== 'claude' || Boolean(p.oneM) === Boolean(config.oneM)),
      ) || null
    );
  }, [profiles, config, selectedAgent]);

  // Auto-select matched profile ID when opening / switching agent if user hasn't picked another
  useEffect(() => {
    if (open && matchedLiveProfile && !selectedProfileId && !formDirtyRef.current) {
      setSelectedProfileId(matchedLiveProfile.id);
      setProfileName(matchedLiveProfile.name);
    }
  }, [open, selectedAgent, matchedLiveProfile?.id]);

  // All agent choices (builtin + any custom agents found on node or saved profiles)
  const agentOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of BUILTIN_AGENTS) map.set(a.id, a.label);
    for (const a of node?.agents || []) {
      if (!map.has(a)) map.set(a, AGENT_NAMES[a] || a);
    }
    for (const p of profiles) {
      if (p.agent && !map.has(p.agent)) map.set(p.agent, AGENT_NAMES[p.agent] || p.agent);
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [node?.agents, profiles]);

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === selectedProfileId) || null,
    [profiles, selectedProfileId],
  );

  const agentProfiles = useMemo(
    () => profiles.filter((p) => p.agent === selectedAgent),
    [profiles, selectedAgent],
  );
  const otherProfiles = useMemo(
    () => profiles.filter((p) => p.agent !== selectedAgent),
    [profiles, selectedAgent],
  );

  const currentFavorites = useMemo(
    () => favorites[selectedAgent] || [],
    [favorites, selectedAgent],
  );

  const isClaude = selectedAgent === 'claude';
  const isCodex = selectedAgent === 'codex';
  const isPenguin = selectedAgent === 'penguin';
  const isAgy = selectedAgent === 'agy';

  const applyProfileToForm = (p: AgentConfigProfileView) => {
    formDirtyRef.current = true;
    setProfileMenuOpen(false);
    setConfirmDeleteProfile(false);
    setError(null);
    setUrlError(null);
    setModelFetchError(null);
    setFetchedModels([]);
    setFetchedFrom('');
    fetchSeqRef.current += 1;

    if (p.agent !== selectedAgent) {
      skipNextRemoteFillRef.current = true;
      setSelectedAgent(p.agent);
    }
    setSelectedProfileId(p.id);
    setProfileName(p.name);
    const norm = normalizeUrlForAgent(p.baseUrl || '', p.agent);
    setBaseUrl(norm.error ? p.baseUrl || '' : norm.value);
    setApiKey('');
    setClearApiKey(false);
    setShowKey(false);
    const rawM = p.model || '';
    const mHas1m = p.agent === 'claude' && (Boolean(p.oneM) || hasOneM(rawM));
    setModel(p.agent === 'claude' ? stripOneM(rawM) : rawM);
    setOneM(mHas1m);
    setProvider(p.extra?.provider || 'custom');
    setWireApi(p.extra?.wireApi || 'responses');
    setReasoningEffort(p.extra?.reasoningEffort || '');
    setUseExperimentalToken(Boolean(p.extra?.useExperimentalToken));
    setClientType(p.extra?.clientType || 'openai-chat');
    setSonnetModel(p.extra?.claudeModels?.sonnet || '');
    setOpusModel(p.extra?.claudeModels?.opus || '');
    setHaikuModel(p.extra?.claudeModels?.haiku || '');
    setClaudeSlotsDirty(false);
  };

  const handleNewProfile = () => {
    formDirtyRef.current = true;
    setProfileMenuOpen(false);
    setConfirmDeleteProfile(false);
    setSelectedProfileId('');
    setProfileName('');
    setBaseUrl('');
    setApiKey('');
    setClearApiKey(false);
    setShowKey(false);
    setModel('');
    setOneM(false);
    setSonnetModel('');
    setOpusModel('');
    setHaikuModel('');
    setClaudeSlotsDirty(false);
    setError(null);
    setUrlError(null);
    setModelFetchError(null);
    setFetchedModels([]);
    setFetchedFrom('');
    fetchSeqRef.current += 1;
  };

  const handleSwitchAgent = (nextAgent: string) => {
    setAgentMenuOpen(false);
    if (nextAgent === selectedAgent) return;
    setSelectedAgent(nextAgent);
    setSelectedProfileId('');
    setConfirmDeleteProfile(false);
    if (nextAgent !== 'claude') setOneM(false);
    if (baseUrl.trim()) {
      const norm = normalizeUrlForAgent(baseUrl, nextAgent);
      if (!norm.error) setBaseUrl(norm.value);
    }
    setFetchedModels([]);
    setFetchedFrom('');
    setModelFetchError(null);
    fetchSeqRef.current += 1;
  };

  const handleModelChange = (val: string) => {
    formDirtyRef.current = true;
    setModel(val);
    if (isClaude && hasOneM(val)) {
      setModel(stripOneM(val));
      setOneM(true);
    }
  };

  const handlePickModelChip = (rawId: string) => {
    formDirtyRef.current = true;
    if (isClaude && hasOneM(rawId)) {
      setModel(stripOneM(rawId));
      setOneM(true);
    } else {
      setModel(isClaude ? stripOneM(rawId) : rawId.trim());
    }
  };

  const handleToggleFavorite = async (targetModel?: string) => {
    const raw = (targetModel ?? model).trim();
    const base = isClaude ? stripOneM(raw) : raw;
    if (!base) return;
    const isFav = currentFavorites.includes(base);
    try {
      const res = isFav
        ? await api.removeFavoriteModel(selectedAgent, base)
        : await api.addFavoriteModel(selectedAgent, base);
      const nextFavs = res.favorites || {};
      setFavorites(nextFavs);
      setAgentProfilesCache(profiles, nextFavs);
    } catch (err) {
      showToast(`收藏操作失败: ${(err as Error).message}`);
    }
  };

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
    if (!node || !isKnownAgentType(selectedAgent)) return;
    if (!isAgy) {
      const norm = normalizeUrlForAgent(baseUrl, selectedAgent);
      if (norm.error) {
        setUrlError(norm.error);
        return;
      }
      setBaseUrl(norm.value);
      setUrlError(null);
    }
    const seq = ++fetchSeqRef.current;
    setFetchingModels(true);
    setModelFetchError(null);
    try {
      const res = await api.fetchAgentConfigModels(node.id, {
        agent: selectedAgent,
        baseUrl: baseUrl.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
        profileId: selectedProfileId || undefined,
        provider: provider.trim() || undefined,
      });
      if (fetchSeqRef.current !== seq) return;
      setFetchedModels(res.models);
      setFetchedFrom(res.sourceUrl);
      setAgentFetchedModelsCache(`${node.id}:${selectedAgent}:${baseUrl.trim().replace(/\/+$/, '')}`, res.models, res.sourceUrl);
      if (res.models.length > 0 && !model.trim()) {
        handlePickModelChip(res.models[0].id);
      }
    } catch (err) {
      if (fetchSeqRef.current !== seq) return;
      setModelFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      if (fetchSeqRef.current === seq) setFetchingModels(false);
    }
  };

  const handleSnapshotCurrent = async () => {
    if (!node || !isKnownAgentType(selectedAgent) || isAgy) return;
    setSaving('snapshot');
    setError(null);
    try {
      const res = await api.snapshotAgentProfile(node.id, {
        agent: selectedAgent,
        name: profileName.trim() || undefined,
        provider: provider.trim() || undefined,
      });
      setProfiles(res.profiles);
      setAgentProfilesCache(res.profiles);
      setSelectedProfileId(res.profile.id);
      setProfileName(res.profile.name);
      showToast(`已将当前配置保存为预设「${res.profile.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  };

  const saveProfileOnly = async (): Promise<AgentConfigProfileView | null> => {
    const norm = normalizeUrlForAgent(baseUrl, selectedAgent);
    if (norm.error) {
      setUrlError(norm.error);
      return null;
    }
    setUrlError(null);
    setBaseUrl(norm.value);
    const cleanModel = isClaude ? stripOneM(model) : model.trim();
    const resolvedName =
      profileName.trim() ||
      `${AGENT_NAMES[selectedAgent] || selectedAgent} · ${cleanModel || norm.value.replace(/^https?:\/\//, '').slice(0, 24) || '新配置'}`;

    const res = await api.saveAgentProfile({
      ...(selectedProfileId ? { id: selectedProfileId } : {}),
      name: resolvedName,
      agent: selectedAgent,
      baseUrl: norm.value,
      ...(clearApiKey
        ? { clearApiKey: true }
        : apiKey.trim()
          ? { apiKey: apiKey.trim() }
          : {}),
      model: cleanModel,
      oneM: isClaude ? oneM : false,
      ...(node && !clearApiKey && !apiKey.trim() ? { sourceNodeId: node.id } : {}),
      extra: {
        ...(isCodex
          ? {
              provider: provider.trim() || 'custom',
              wireApi,
              reasoningEffort,
              useExperimentalToken,
            }
          : {}),
        ...(isClaude
          ? {
              apiKeyEnvKey: config?.apiKeyEnvKey,
              ...(claudeSlotsDirty
                ? {
                    claudeModels: {
                      ...(sonnetModel.trim() ? { sonnet: sonnetModel.trim() } : {}),
                      opus: opusModel.trim(),
                      haiku: haikuModel.trim(),
                    },
                  }
                : {}),
            }
          : {}),
        ...(isPenguin
          ? {
              provider: provider.trim() || 'custom',
              clientType,
            }
          : {}),
      },
    });
    setProfiles(res.profiles);
    setAgentProfilesCache(res.profiles);
    setSelectedProfileId(res.profile.id);
    setProfileName(res.profile.name);
    return res.profile;
  };

  const handleSavePresetOnly = async () => {
    if (isAgy) return;
    setSaving('save');
    setError(null);
    try {
      const saved = await saveProfileOnly();
      if (saved) showToast(`已保存预设「${saved.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  };

  const handleSaveAndApply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!node || isAgy) return;
    const norm = normalizeUrlForAgent(baseUrl, selectedAgent);
    if (norm.error) {
      setUrlError(norm.error);
      return;
    }
    setUrlError(null);
    setBaseUrl(norm.value);
    setSaving('apply');
    setError(null);

    try {
      // 1. Save / update profile in Hub library
      const savedProf = await saveProfileOnly();
      if (!savedProf) return;

      // 2. Apply to current target server if supported agent
      if (isKnownAgentType(selectedAgent)) {
        const cleanModel = isClaude ? stripOneM(model) : model.trim();
        const res = await api.updateAgentConfig(node.id, {
          agent: selectedAgent,
          profileId: savedProf.id,
          baseUrl: norm.value,
          ...(clearApiKey
            ? { clearApiKey: true }
            : apiKey.trim()
              ? { apiKey: apiKey.trim() }
              : {}),
          model: cleanModel,
          oneM: isClaude ? oneM : false,
          ...(isClaude
            ? {
                apiKeyEnvKey: config?.apiKeyEnvKey,
                ...(claudeSlotsDirty
                  ? {
                      claudeModels: {
                        ...(sonnetModel.trim() ? { sonnet: sonnetModel.trim() } : {}),
                        opus: opusModel.trim(),
                        haiku: haikuModel.trim(),
                      },
                    }
                  : {}),
              }
            : {}),
          ...(isCodex
            ? {
                provider: provider.trim() || 'custom',
                wireApi,
                reasoningEffort,
                useExperimentalToken,
              }
            : {}),
          ...(isPenguin
            ? {
                provider: provider.trim() || 'custom',
                clientType,
              }
            : {}),
        });
        setConfig(res.config);
        setAgentConfigCache(node.id, selectedAgent, res.config);
        invalidateNodeModels(node.id, selectedAgent);
        showToast(`已保存并应用到 ${node.name}（${AGENT_NAMES[selectedAgent] || selectedAgent}）`);
        onClose();
      } else {
        showToast(`已保存预设「${savedProf.name}」`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  };

  const handleDeleteProfile = async () => {
    if (!selectedProfile) return;
    if (!confirmDeleteProfile) {
      setConfirmDeleteProfile(true);
      setTimeout(() => setConfirmDeleteProfile(false), 3200);
      return;
    }
    setConfirmDeleteProfile(false);
    try {
      const res = await api.deleteAgentProfile(selectedProfile.id);
      setProfiles(res.profiles);
      setAgentProfilesCache(res.profiles);
      setSelectedProfileId('');
      showToast(`已删除预设「${selectedProfile.name}」（不影响设备现有配置）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const activePenguinGroup = config?.penguinGroups?.find((g) => g.name === provider);
  const effectiveHasKey = Boolean(
    selectedProfile?.hasApiKey ||
      (isPenguin ? activePenguinGroup?.hasApiKey : config?.hasApiKey),
  );
  const effectiveKeyPreview =
    selectedProfile?.apiKeyPreview ||
    (isPenguin ? activePenguinGroup?.apiKeyPreview : config?.apiKeyPreview) ||
    '';

  const baseModelNow = isClaude ? stripOneM(model) : model.trim();
  const isCurrentFavorited = Boolean(baseModelNow) && currentFavorites.includes(baseModelNow);

  // Deduplicate fetched models against favorites using base model name (llm-config-switch rule)
  const dedupedFetchedModels = useMemo(() => {
    const favSet = new Set(currentFavorites.map((m) => (isClaude ? stripOneM(m) : m)));
    const seen = new Set<string>();
    const out: ModelOption[] = [];
    for (const m of fetchedModels) {
      const key = isClaude ? stripOneM(m.id) : m.id.trim();
      if (!key || favSet.has(key) || seen.has(key)) continue;
      seen.add(key);
      out.push(m);
    }
    if (!modelFilter.trim()) return out;
    const q = modelFilter.trim().toLowerCase();
    return out.filter((m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q));
  }, [fetchedModels, currentFavorites, isClaude, modelFilter]);

  const title = node ? `模型配置 · ${node.name}` : '模型配置';

  return (
    <Modal open={open} onClose={onClose} title={title} maxWidth="max-w-2xl">
      {!node ? null : (
        <form onSubmit={handleSaveAndApply} className="space-y-4">
          {/* 1. Live Applied Status Strip on Target Node */}
          <div className="ovis-tonal-well rounded-xl px-3.5 py-2.5 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                {isKnownAgentType(selectedAgent) && <AgentIcon agent={selectedAgent} className="h-4 w-4 shrink-0" />}
                <span className="text-xs font-semibold text-zinc-100">
                  {AGENT_NAMES[selectedAgent] || selectedAgent}
                </span>
                {matchedLiveProfile && (
                  <span className="rounded-md bg-sky-400/15 px-1.5 py-0.5 text-[11px] font-medium text-sky-400">
                    {matchedLiveProfile.name}
                  </span>
                )}
                {!loading && config?.hasApiKey && (
                  <span className="font-mono-code inline-flex items-center gap-1 text-[11px] text-emerald-400">
                    <ShieldCheck className="h-3 w-3" />
                    {config.apiKeyPreview || '已配置'}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {!isAgy && !loading && config && (config.baseUrl || config.model) && (
                  <button
                    type="button"
                    disabled={saving !== null}
                    onClick={() => void handleSnapshotCurrent()}
                    title="把当前设备上的实时配置（含远端 API Key）直接存为可复用预设"
                    className="ovis-pill-surface inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 text-[11px] text-zinc-300 hover:text-zinc-100 cursor-pointer"
                  >
                    {saving === 'snapshot' ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <BookmarkPlus className="h-3 w-3 text-sky-400" />
                    )}
                    <span>存为预设</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    skipNextRemoteFillRef.current = false;
                    forceReloadRef.current = true;
                    setReloadSeq((n) => n + 1);
                  }}
                  title="重新读取当前设备配置文件"
                  className="ovis-pill-surface inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 text-[11px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin text-sky-400' : ''}`} />
                  <span>刷新</span>
                </button>
              </div>
            </div>

            <div className="font-mono-code flex flex-wrap items-center gap-x-2 gap-y-0.5 truncate text-[11px] text-zinc-400">
              {loading ? (
                <span>读取远端配置中...</span>
              ) : loadError ? (
                <span className="text-red-400">读取失败：{loadError}</span>
              ) : config ? (
                <>
                  <span className="truncate">{config.baseUrl || config.configPath}</span>
                  {config.model && (
                    <>
                      <span className="text-zinc-600">·</span>
                      <span className="text-zinc-200">
                        {config.model}
                        {config.agent === 'claude' && config.oneM ? '[1m]' : ''}
                      </span>
                    </>
                  )}
                </>
              ) : (
                <span>未读取到配置文件</span>
              )}
            </div>
          </div>

          {/* 2. Saved Profile Selector Bar */}
          {!isAgy && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-zinc-300">已保存配置</label>
                <button
                  type="button"
                  onClick={handleNewProfile}
                  className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-sky-400 hover:bg-white/[0.06] cursor-pointer"
                >
                  <Plus className="h-3 w-3" /> 新建配置
                </button>
              </div>

              <div ref={profileMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setProfileMenuOpen((v) => !v)}
                  className="ovis-tonal-well flex h-9.5 w-full items-center justify-between gap-2 rounded-xl border border-white/[0.08] px-3 text-left text-xs text-zinc-100 transition-colors hover:border-white/[0.16] cursor-pointer"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {selectedProfile ? (
                      <>
                        {isKnownAgentType(selectedProfile.agent) && (
                          <AgentIcon agent={selectedProfile.agent} className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span className="truncate font-medium">{selectedProfile.name}</span>
                        <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] text-zinc-400">
                          {AGENT_NAMES[selectedProfile.agent] || selectedProfile.agent}
                        </span>
                      </>
                    ) : (
                      <span className="text-zinc-400">
                        {profiles.length > 0 ? `选择已保存预设（共 ${profiles.length} 套）或编辑新配置` : '尚未保存预设，填写后点击保存即可复用'}
                      </span>
                    )}
                  </span>
                  <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform ${profileMenuOpen ? 'rotate-180' : ''}`} />
                </button>

                {profileMenuOpen && (
                  <div className="ovis-pop-panel absolute left-0 right-0 top-full z-40 mt-1.5 max-h-64 overflow-y-auto rounded-xl p-1.5">
                    <button
                      type="button"
                      onClick={handleNewProfile}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                        !selectedProfileId ? 'ovis-active-row font-medium' : 'text-zinc-300 hover:bg-white/[0.06]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <Plus className="h-3.5 w-3.5 text-sky-400" />
                        <span>新建未保存配置</span>
                      </span>
                      {!selectedProfileId && <Check className="h-3.5 w-3.5 text-sky-400" />}
                    </button>

                    {agentProfiles.length > 0 && (
                      <>
                        <div className="mt-1 px-2.5 py-1 text-[10.5px] font-medium text-zinc-500">
                          {AGENT_NAMES[selectedAgent] || selectedAgent} 预设
                        </div>
                        {agentProfiles.map((p) => {
                          const active = p.id === selectedProfileId;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => applyProfileToForm(p)}
                              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                                active ? 'ovis-active-row font-medium' : 'text-zinc-200 hover:bg-white/[0.06]'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  {isKnownAgentType(p.agent) && <AgentIcon agent={p.agent} className="h-3.5 w-3.5 shrink-0" />}
                                  <span className="truncate font-medium">{p.name}</span>
                                  {p.model && (
                                    <span className="font-mono-code truncate text-[11px] text-zinc-400">
                                      {p.model}{p.agent === 'claude' && p.oneM ? '[1m]' : ''}
                                    </span>
                                  )}
                                </div>
                                {p.baseUrl && (
                                  <div className="font-mono-code mt-0.5 truncate text-[10.5px] text-zinc-500">
                                    {p.baseUrl}
                                  </div>
                                )}
                              </div>
                              {active && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                            </button>
                          );
                        })}
                      </>
                    )}

                    {otherProfiles.length > 0 && (
                      <>
                        <div className="mt-1.5 border-t border-white/[0.06] px-2.5 pb-1 pt-2 text-[10.5px] font-medium text-zinc-500">
                          其他 Agent 预设
                        </div>
                        {otherProfiles.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => applyProfileToForm(p)}
                            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-300 transition-colors hover:bg-white/[0.06] cursor-pointer"
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              {isKnownAgentType(p.agent) && <AgentIcon agent={p.agent} className="h-3.5 w-3.5 shrink-0" />}
                              <span className="truncate">{p.name}</span>
                              <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] text-zinc-400">
                                {AGENT_NAMES[p.agent] || p.agent}
                              </span>
                            </div>
                          </button>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 3. Profile Name & Custom Agent Dropdown (Zero native <select>) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {!isAgy && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">配置名称</label>
                <Input
                  value={profileName}
                  onChange={(e) => { formDirtyRef.current = true; setProfileName(e.target.value); }}
                  placeholder="例如：公司代理 Claude"
                />
              </div>
            )}

            <div className={`space-y-1.5 ${isAgy ? 'sm:col-span-2' : ''}`}>
              <label className="text-xs font-medium text-zinc-300">目标 Agent</label>
              <div ref={agentMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setAgentMenuOpen((v) => !v)}
                  className="ovis-tonal-well flex h-9.5 w-full items-center justify-between gap-2 rounded-xl border border-white/[0.08] px-3 text-left text-xs text-zinc-100 transition-colors hover:border-white/[0.16] cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    {isKnownAgentType(selectedAgent) && <AgentIcon agent={selectedAgent} className="h-3.5 w-3.5 shrink-0" />}
                    <span className="font-medium">{AGENT_NAMES[selectedAgent] || selectedAgent}</span>
                  </span>
                  <ChevronDown className={`h-3.5 w-3.5 text-zinc-500 transition-transform ${agentMenuOpen ? 'rotate-180' : ''}`} />
                </button>

                {agentMenuOpen && (
                  <div className="ovis-pop-panel absolute left-0 right-0 top-full z-40 mt-1.5 rounded-xl p-1.5 space-y-0.5">
                    {agentOptions.map((opt) => {
                      const active = opt.id === selectedAgent;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleSwitchAgent(opt.id)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                            active ? 'ovis-active-row font-medium' : 'text-zinc-200 hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="flex items-center gap-2">
                            {isKnownAgentType(opt.id) && <AgentIcon agent={opt.id} className="h-3.5 w-3.5 shrink-0" />}
                            <span>{opt.label}</span>
                          </span>
                          {active && <Check className="h-3.5 w-3.5 text-sky-400" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          {isAgy ? (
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
              {isPenguin && config?.penguinGroups && config.penguinGroups.length > 0 && (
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

              {/* Base URL */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-zinc-300">Base URL</label>
                  <span className="text-[11px] text-zinc-500">
                    {isClaude ? '自动移除末尾 /v1' : isCodex ? '自动补齐末尾 /v1' : ''}
                  </span>
                </div>
                <Input
                  className={`font-mono-code ${urlError ? 'border-red-400/60' : ''}`}
                  value={baseUrl}
                  onChange={(e) => {
                    formDirtyRef.current = true;
                    setBaseUrl(e.target.value);
                    setUrlError(null);
                  }}
                  onBlur={() => {
                    if (!baseUrl.trim()) return;
                    const norm = normalizeUrlForAgent(baseUrl, selectedAgent);
                    if (norm.error) setUrlError(norm.error);
                    else {
                      setUrlError(null);
                      setBaseUrl(norm.value);
                    }
                  }}
                  placeholder={isClaude ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'}
                />
                {urlError && <div className="text-[11.5px] text-red-400">{urlError}</div>}
              </div>

              {/* API Key */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-zinc-300">API Key</label>
                  {effectiveHasKey && (
                    <button
                      type="button"
                      onClick={() => {
                        setClearApiKey((v) => !v);
                        setApiKey('');
                      }}
                      className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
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
                    onChange={(e) => { formDirtyRef.current = true; setApiKey(e.target.value); }}
                    placeholder={
                      clearApiKey
                        ? '保存后将移除现有 API Key'
                        : effectiveHasKey
                          ? `已配置 ${effectiveKeyPreview}（留空保持不变）`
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
              </div>

              {/* Model + Claude 1M Switch + Favorite + Fetch Models */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-zinc-300">默认模型</label>
                  <button
                    type="button"
                    disabled={!baseModelNow}
                    onClick={() => void handleToggleFavorite()}
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] transition-colors cursor-pointer disabled:opacity-35 ${
                      isCurrentFavorited
                        ? 'bg-amber-400/15 font-medium text-amber-400'
                        : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100'
                    }`}
                  >
                    <Star className={`h-3 w-3 ${isCurrentFavorited ? 'fill-current' : ''}`} />
                    <span>{isCurrentFavorited ? '已收藏' : '收藏模型'}</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <Input
                    className="font-mono-code min-w-0 flex-1"
                    value={model}
                    onChange={(e) => handleModelChange(e.target.value)}
                    placeholder={isClaude ? 'claude-sonnet-4-6' : '输入或获取模型 ID'}
                  />

                  {/* Claude Code 1M Context Switch (hidden for Codex & others) */}
                  {isClaude && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={oneM}
                      onClick={() => { formDirtyRef.current = true; setOneM((v) => !v); }}
                      title="仅 Claude Code 可用：开启后写入的模型名自动追加 [1m]"
                      className={`inline-flex h-9.5 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors cursor-pointer ${
                        oneM
                          ? 'border-sky-400/45 bg-sky-400/15 text-sky-300'
                          : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      <span
                        className={`h-2 w-2 rounded-full transition-colors ${
                          oneM ? 'bg-sky-400' : 'bg-zinc-600'
                        }`}
                      />
                      <span>1M</span>
                    </button>
                  )}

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

                {/* Favorite Models Chips (always visible when non-empty) */}
                {currentFavorites.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-zinc-500">
                      收藏模型 ({currentFavorites.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {currentFavorites.map((fav) => {
                        const active = baseModelNow === fav;
                        return (
                          <span
                            key={fav}
                            className={`inline-flex max-w-full items-center overflow-hidden rounded-lg border text-[11.5px] transition-colors ${
                              active
                                ? 'border-sky-400/50 bg-sky-400/15 text-sky-300'
                                : 'border-white/[0.09] bg-white/[0.03] text-zinc-300 hover:border-white/[0.18]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => handlePickModelChip(fav)}
                              className="font-mono-code truncate px-2 py-1 text-left cursor-pointer"
                            >
                              {fav}
                            </button>
                            <button
                              type="button"
                              aria-label={`取消收藏 ${fav}`}
                              onClick={() => void handleToggleFavorite(fav)}
                              className="border-l border-white/[0.07] px-1.5 py-1 text-zinc-500 hover:bg-white/[0.08] hover:text-red-400 cursor-pointer"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Fetched Upstream Models */}
                {fetchedModels.length > 0 && (
                  <div className="ovis-tonal-well space-y-2 rounded-xl p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-code truncate text-[11px] text-zinc-500">
                        接口模型 ({fetchedModels.length}) · {fetchedFrom}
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
                    <div className="max-h-36 flex flex-wrap gap-1.5 overflow-y-auto pr-0.5">
                      {dedupedFetchedModels.map((m) => {
                        const selected = baseModelNow === (isClaude ? stripOneM(m.id) : m.id);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => handlePickModelChip(m.id)}
                            className={`font-mono-code inline-flex max-w-full items-center gap-1 rounded-lg border px-2 py-1 text-[11.5px] transition-colors cursor-pointer ${
                              selected
                                ? 'border-sky-400/50 bg-sky-400/15 font-medium text-sky-300'
                                : 'border-white/[0.08] bg-white/[0.025] text-zinc-300 hover:border-white/[0.18] hover:bg-white/[0.06]'
                            }`}
                          >
                            <span className="truncate">{m.id}</span>
                            {selected && <Check className="h-3 w-3 shrink-0 text-sky-400" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Collapsible Advanced Options */}
              {(isCodex || isClaude || isPenguin) && (
                <div className="rounded-xl border border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer"
                  >
                    <span>高级选项</span>
                    {showAdvanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  </button>

                  {showAdvanced && (
                    <div className="space-y-3 border-t border-white/[0.06] px-3 py-3">
                      {isCodex && (
                        <>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div className="space-y-1">
                              <label className="text-[11px] font-medium text-zinc-400">Provider 名称</label>
                              <Input
                                className="font-mono-code h-8 text-xs"
                                value={provider}
                                onChange={(e) => setProvider(e.target.value)}
                                placeholder="custom"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[11px] font-medium text-zinc-400">接口协议 (wire_api)</label>
                              <div className="ovis-tonal-well inline-flex h-8 w-full items-center gap-1 rounded-lg p-0.5">
                                {CODEX_WIRE_OPTIONS.map((w) => (
                                  <button
                                    key={w}
                                    type="button"
                                    onClick={() => setWireApi(w)}
                                    className={`font-mono-code flex-1 rounded-md py-1 text-[11px] transition-colors cursor-pointer ${
                                      wireApi === w ? 'ovis-active-chip font-medium' : 'text-zinc-400 hover:text-zinc-100'
                                    }`}
                                  >
                                    {w}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>

                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-zinc-400">推理强度 (model_reasoning_effort)</label>
                            <div className="ovis-tonal-well grid grid-cols-5 gap-1 rounded-lg p-0.5">
                              {CODEX_EFFORT_OPTIONS.map((opt) => (
                                <button
                                  key={opt.id || 'default'}
                                  type="button"
                                  onClick={() => setReasoningEffort(opt.id)}
                                  className={`font-mono-code rounded-md py-1 text-[11px] transition-colors cursor-pointer ${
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

                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-zinc-400">密钥写入方式</label>
                            <div className="ovis-tonal-well flex flex-wrap items-center gap-1 rounded-lg p-0.5">
                              <button
                                type="button"
                                onClick={() => setUseExperimentalToken(false)}
                                className={`flex-1 rounded-md px-2 py-1 text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
                                  !useExperimentalToken ? 'ovis-active-chip font-medium' : 'text-zinc-400 hover:text-zinc-100'
                                }`}
                              >
                                auth.json (API Key 模式)
                              </button>
                              <button
                                type="button"
                                onClick={() => setUseExperimentalToken(true)}
                                className={`flex-1 rounded-md px-2 py-1 text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
                                  useExperimentalToken ? 'ovis-active-chip font-medium' : 'text-zinc-400 hover:text-zinc-100'
                                }`}
                              >
                                config.toml (保留官方登录)
                              </button>
                            </div>
                          </div>
                        </>
                      )}

                      {isClaude && (() => {
                        const slotModels =
                          fetchedModels.length > 0
                            ? fetchedModels
                            : modelsCache[`${node.id}:claude`]?.models || [];
                        return (
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                            <SlotModelCombobox
                              label="Sonnet 覆盖"
                              value={sonnetModel}
                              placeholder="默认跟随主模型"
                              favorites={currentFavorites}
                              models={slotModels}
                              fetching={fetchingModels}
                              defaultOneM={oneM}
                              onFetchModels={() => void handleFetchModels()}
                              onChange={(val) => {
                                setSonnetModel(val);
                                formDirtyRef.current = true;
                                setClaudeSlotsDirty(true);
                              }}
                            />
                            <SlotModelCombobox
                              label="Opus 覆盖"
                              value={opusModel}
                              placeholder="选填"
                              favorites={currentFavorites}
                              models={slotModels}
                              fetching={fetchingModels}
                              defaultOneM={oneM}
                              onFetchModels={() => void handleFetchModels()}
                              onChange={(val) => {
                                setOpusModel(val);
                                formDirtyRef.current = true;
                                setClaudeSlotsDirty(true);
                              }}
                            />
                            <SlotModelCombobox
                              label="Haiku 覆盖"
                              value={haikuModel}
                              placeholder="选填"
                              favorites={currentFavorites}
                              models={slotModels}
                              fetching={fetchingModels}
                              defaultOneM={oneM}
                              alignRight
                              onFetchModels={() => void handleFetchModels()}
                              onChange={(val) => {
                                setHaikuModel(val);
                                formDirtyRef.current = true;
                                setClaudeSlotsDirty(true);
                              }}
                            />
                          </div>
                        );
                      })()}

                      {isPenguin && (
                        <div className="space-y-2.5">
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-zinc-400">分组标识 (--provider)</label>
                            <Input
                              className="font-mono-code h-8 text-xs"
                              value={provider}
                              onChange={(e) => setProvider(e.target.value)}
                              placeholder="custom"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-zinc-400">协议类型 (client_type)</label>
                            <div className="flex flex-wrap gap-1.5">
                              {PENGUIN_CLIENT_OPTIONS.map((ct) => (
                                <button
                                  key={ct}
                                  type="button"
                                  onClick={() => setClientType(ct)}
                                  className={`font-mono-code rounded-lg px-2 py-1 text-[11px] transition-colors cursor-pointer ${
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
                    </div>
                  )}
                </div>
              )}

              {error && (
                <div className="rounded-xl bg-red-500/12 px-3 py-2 text-xs text-red-300">{error}</div>
              )}

              {/* 4. Action Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                <div>
                  {selectedProfile && (
                    <Button
                      type="button"
                      size="sm"
                      variant={confirmDeleteProfile ? 'danger' : 'ghost'}
                      onClick={() => void handleDeleteProfile()}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{confirmDeleteProfile ? '确认删除预设' : '删除预设'}</span>
                    </Button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <Button type="button" variant="ghost" onClick={onClose}>
                    取消
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={saving !== null}
                    onClick={() => void handleSavePresetOnly()}
                  >
                    {saving === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    <span>仅保存预设</span>
                  </Button>
                  <Button type="submit" variant="primary" disabled={saving !== null}>
                    {saving === 'apply' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>{saving === 'apply' ? '应用中...' : '保存并应用'}</span>
                  </Button>
                </div>
              </div>
            </>
          )}
        </form>
      )}
    </Modal>
  );
}
