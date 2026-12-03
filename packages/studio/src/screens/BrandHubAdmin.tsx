import { useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, Boxes, Check, Eye, FileStack, Grid3x3, LayoutDashboard, Palette, Power,
  Save, SlidersHorizontal, Sparkles,
} from 'lucide-react';
import {
  api,
  type BrandDna,
  type BrandHubConfig,
  type BrandHubStatus,
  type BrandModuleConfig,
  type BrandProject,
} from '../api.js';

import { ErrorPanel } from '../components/ErrorPanel.js';
import ToolHost from '../components/ToolHost.js';
import { openedFrom } from '../editor/BrandCanvas.js';
import { designSvg } from '../editor/render.js';
import BrandDnaEditor, { dnaDescribed } from '../components/BrandDnaEditor.js';
import BrandModuleEditor, { moduleConfigOf } from '../components/BrandModuleEditor.js';
import BrandRulesEditor from '../components/BrandRulesEditor.js';
import { brandRulesOf, moduleIcon, servedByBrand } from '../components/brandModules.js';
import './BrandHubAdmin.css';

/**
 * The studio's side of a client's Brand Hub.
 *
 * The hub's service status and paid entitlement, the brand *identity*, the
 * modules the client gets, and what those modules let them change live here.
 * Everything the hub *shows* — colours, type, files — is managed where it
 * already was (the Brand tab, the Files panel), because a second place to
 * approve a file is a second place for it to be wrong.
 *
 * The order of the screen is the order of the argument. A designer describes
 * the brand first, because the description is what narrows the modules; they
 * configure the modules second, because presets and locks only mean something
 * against a module; the rules come last, because they are the floor under both
 * rather than a per-module decision.
 *
 * A hub starts as a draft: it exists, the studio can fill it and try the tools
 * as the client would, and the client sees nothing until it is switched to
 * active.
 */

const STATUS: { id: BrandHubStatus; label: string; detail: string }[] = [
  { id: 'draft', label: 'Draft', detail: 'Set up here; the client does not see it yet.' },
  { id: 'active', label: 'Active', detail: 'The client has a Brand Hub in their portal.' },
  { id: 'suspended', label: 'Suspended', detail: 'Hidden from the client for now; nothing is lost.' },
  { id: 'archived', label: 'Archived', detail: 'Closed. Kept for the record.' },
];

type AdminPanel = 'overview' | 'identity' | 'modules' | 'rules' | 'projects';
const PANELS: { id: AdminPanel; label: string; icon: typeof LayoutDashboard; hint: string }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, hint: 'Service and availability' },
  { id: 'identity', label: 'Brand identity', icon: Palette, hint: 'Systems and direction' },
  { id: 'modules', label: 'Creative tools', icon: Sparkles, hint: 'Client tools and presets' },
  { id: 'rules', label: 'Brand rules', icon: SlidersHorizontal, hint: 'Allowed colors, type, and exports' },
  { id: 'projects', label: 'Projects', icon: FileStack, hint: 'Preview tools and saved designs' },
];

/** The whole hub config as it stands, with the rules defaulted so a save is never partial. */
function configOf(hub: { config?: Partial<BrandHubConfig> } | undefined): BrandHubConfig {
  return {
    modules: hub?.config?.modules ?? {},
    rules: brandRulesOf(hub?.config?.rules),
  };
}

/** The DNA as it stands, tolerating a hub written before the field existed. */
function dnaOf(hub: { dna?: Partial<BrandDna> } | undefined): BrandDna {
  const note = hub?.dna?.note;
  return { systems: hub?.dna?.systems ?? [], ...(note ? { note } : {}) };
}

export default function BrandHubAdmin({ clientId, onPreview }: {
  clientId: string; onPreview: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const hub = useQuery({ queryKey: ['brand-hub', clientId], queryFn: () => api.brandHub(clientId) });
  const values = useQuery({ queryKey: ['brand', clientId], queryFn: () => api.brand(clientId) });
  const assets = useQuery({ queryKey: ['assets', clientId], queryFn: () => api.assets(clientId) });
  const projects = useQuery({ queryKey: ['brand-projects', clientId], queryFn: () => api.brandProjects(clientId) });
  const [trying, setTrying] = useState<{ toolId: string; project?: BrandProject } | undefined>(undefined);
  const [panel, setPanel] = useState<AdminPanel>('overview');

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['brand-hub', clientId] });
    void queryClient.invalidateQueries({ queryKey: ['brand-hubs'] });
    void queryClient.invalidateQueries({ queryKey: ['brand-projects', clientId] });
  };
  const set = useMutation({
    mutationFn: (input: { status?: BrandHubStatus; paid?: boolean; tools?: string[]; dna?: Partial<BrandDna>; config?: BrandHubConfig }) =>
      api.setBrandHub(clientId, input),
    onSuccess: refresh,
  });

  if (hub.isPending) return <div className="bha-state" role="status">Opening Brand Hub workspace…</div>;
  if (hub.error || values.error || assets.error || projects.error) {
    return (
      <div className="bha-state"><ErrorPanel
          title="Could not load the Brand Hub"
          error={hub.error ?? values.error ?? assets.error ?? projects.error}
          onRetry={() => {
            void hub.refetch();
            void values.refetch();
            void assets.refetch();
            void projects.refetch();
          }}
        /></div>
    );
  }

  const record = hub.data.hub;
  const modules = hub.data.modules;
  const described = dnaDescribed(dnaOf(record));
  const config = configOf(record);
  const rules = config.rules;
  const approved = (assets.data ?? []).filter((a) => a.approved);
  const brandValues = values.data ?? [];
  const busy = set.isPending;

  // Which modules the description actually buys. Computed here as well as on
  // the server so the studio can see a module go quiet the moment a system is
  // unticked, rather than only after a save.
  const systems = dnaOf(record).systems;
  const served = modules.filter((m) => servedByBrand(systems, m.capability));
  const unserved = modules.length - served.length;

  const toggleTool = (id: string): void => {
    const next = record?.tools.includes(id) ? record.tools.filter((t) => t !== id) : [...(record?.tools ?? []), id];
    set.mutate({ tools: next });
  };
  const saveDna = (dna: BrandDna): void => { set.mutate({ dna }); };
  const saveModule = (toolId: string, next: BrandModuleConfig): void => {
    set.mutate({ config: { ...config, modules: { ...config.modules, [toolId]: next } } });
  };
  const saveRules = (next: BrandHubConfig['rules']): void => {
    set.mutate({ config: { ...config, rules: next } });
  };

  if (trying) {
    const module = modules.find((m) => m.id === trying.toolId);
    return (
      <section className="bha-preview">
        <header className="bha-preview-head"><button type="button" onClick={() => setTrying(undefined)}><ArrowLeft size={14} /> Brand Hub</button>
          <span>{module?.name ?? trying.toolId}</span><span className="bha-preview-context">Client preview · saves to their Projects</span></header>
        {module && (
          <ToolHost
            toolId={trying.toolId}
            module={module}
            availableModules={served.filter((entry) => record?.tools.includes(entry.id))}
            allCanvasFormats={record?.tools.includes('brand-canvas') ?? false}
            rules={rules}
            clientId={clientId}
            assets={approved}
            values={brandValues}
            project={trying.project}
            onSaved={(saved) => setTrying({ toolId: trying.toolId, project: saved })}
            onClose={() => setTrying(undefined)}
          />
        )}
      </section>
    );
  }

  if (!record) {
    return (
      <section className="bha-start">
        <header className="bha-top"><span className="bha-brandmark">E</span><strong>BRAND HUB <span>/</span> SETUP</strong><span className="bha-top-spacer" /><span className="bha-status-pill is-draft">Not set up</span></header>
        <div className="bha-start-workarea">
          <main className="bha-start-main">
            <span className="bha-start-icon"><Boxes size={24} /></span>
            <p className="bha-eyebrow">CLIENT WORKSPACE</p>
            <h1>Give this brand a place to grow.</h1>
            <p>A Brand Hub gives a client their approved identity, assets, and creative tools in one working space.</p>
            <button type="button" className="bha-primary" disabled={busy} onClick={() => set.mutate({ status: 'draft', tools: [] })}>
              <Power size={14} aria-hidden="true" /> Set up Brand Hub
            </button>
          </main>
          <aside className="bha-start-inspector"><span className="bha-inspector-label">BEFORE YOU BEGIN</span>
            <div><strong>Brand identity</strong><span>Describe the systems this brand uses.</span></div>
            <div><strong>Creative tools</strong><span>Choose the tools that fit their service.</span></div>
            <div><strong>Availability</strong><span>Keep it in draft until setup is ready.</span></div>
          </aside>
        </div>
      </section>
    );
  }

  const enabled = modules.filter((module) => record.tools.includes(module.id));
  const designStudioServiceActive = served.some((module) => module.available && record.tools.includes(module.id));
  const titles: Record<AdminPanel, string> = {
    overview: 'Hub overview', identity: 'Brand identity', modules: 'Creative tools', rules: 'Brand rules', projects: 'Design projects',
  };
  const descriptions: Record<AdminPanel, string> = {
    overview: 'Manage this client’s service and launch state.',
    identity: 'Describe the visual systems that shape the tools.',
    modules: 'Choose what this client can use in their workspace.',
    rules: 'Set the guardrails used by every creative tool.',
    projects: 'Open saved work or preview tools as the client.',
  };

  return (
    <section className="bha">
      <header className="bha-top">
        <span className="bha-brandmark">E</span>
        <div className="bha-breadcrumb"><span>CLIENT STUDIO</span><strong>Brand Hub <span>/</span> {titles[panel]}</strong></div>
        <span className="bha-top-spacer" />
        <button
          type="button"
          className="bha-preview-toggle"
          aria-pressed="false"
          aria-label="Turn on client preview"
          title="Preview the client Brand Hub"
          onClick={onPreview}
        >
          <Eye size={15} aria-hidden="true" />
          <span>Client preview</span>
          <strong>Off</strong>
          <i aria-hidden="true"><b /></i>
        </button>
        <span className={`bha-status-pill ${record.status === 'active' ? 'is-active' : 'is-draft'}`}><i />{record.status}</span>
        <span className={`bha-save-state${set.isError ? ' is-error' : ''}`} role="status">{busy ? <><Save size={12} /> Saving</> : set.isError ? 'Save failed' : <><Check size={12} /> Up to date</>}</span>
      </header>

      <div className="bha-workarea">
        <nav className="bha-rail" aria-label="Brand Hub setup panels">
          {PANELS.map((item) => (
            <button key={item.id} type="button" className="bha-rail-button" aria-current={panel === item.id ? 'page' : undefined}
              title={`${item.label} — ${item.hint}`} aria-label={item.label} onClick={() => setPanel(item.id)}>
              <item.icon size={17} strokeWidth={1.8} /><span>{item.label}</span>
            </button>
          ))}
          <div className="bha-rail-spacer" />
          <span className="bha-rail-client" title={`Client ${clientId}`}>{clientId.slice(0, 1).toUpperCase()}</span>
        </nav>

        <main className="bha-main">
          <header className="bha-panel-head">
            <div><p className="bha-eyebrow">BRAND HUB / {titles[panel].toUpperCase()}</p><h1>{titles[panel]}</h1><p>{descriptions[panel]}</p></div>
            {panel === 'projects' && <span className="bha-inline-meta">{projects.data?.length ?? 0} saved designs</span>}
          </header>

          {set.isError && <div className="bha-save-error" role="alert"><span>These changes could not be saved. Your current settings are still shown.</span><button type="button" onClick={() => set.variables && set.mutate(set.variables)}>Try again</button></div>}

          <div className="bha-panel-content">
            {panel === 'overview' && (
              <div className="bha-overview-layout">
                <section className="bha-service-panel">
                  <div className="bha-service-intro"><span className="bha-section-kicker">SERVICE STATUS</span><h2>Brand Hub for this client</h2>
                    <p>Control access to their brand workspace and the paid service entitlement.</p></div>
                  <label className="bha-paid-toggle">
                    <input type="checkbox" checked={record.paid} disabled={busy}
                      onChange={(event) => set.mutate({ paid: event.currentTarget.checked })} />
                    <span className="bha-toggle-copy"><strong>Paid service · always on</strong><small>Keep Brand Hub active while this client is entitled to it.</small></span>
                    <span className="bha-toggle-track" aria-hidden="true" />
                  </label>
                  <div className="bha-availability"><span className="bha-section-kicker">AVAILABILITY</span>
                    <div className="bha-status-options" role="radiogroup" aria-label="Brand Hub availability">
                      {STATUS.map((status) => (
                        <label key={status.id} className={record.status === status.id ? 'is-selected' : ''} title={status.detail}>
                          <input type="radio" name="hub-status" value={status.id} checked={record.status === status.id}
                            disabled={busy || record.paid} onChange={() => set.mutate({ status: status.id })} />
                          <span>{status.label}</span>
                        </label>
                      ))}
                    </div>
                    <p>{STATUS.find((status) => status.id === record.status)?.detail}</p>
                  </div>
                </section>

                <section className="bha-quick-grid" aria-label="Brand Hub setup sections">
                  {PANELS.slice(1).map((item) => {
                    const Icon = item.icon;
                    const count = item.id === 'identity' ? systems.length
                      : item.id === 'modules' ? enabled.length
                        : item.id === 'rules' ? rules.colors.length + rules.fonts.length + rules.exports.length
                          : projects.data?.length ?? 0;
                    const unit = item.id === 'identity' ? 'systems' : item.id === 'modules' ? 'enabled tools' : item.id === 'rules' ? 'rules' : 'designs';
                    return <button key={item.id} type="button" className="bha-quick-card" onClick={() => setPanel(item.id)}>
                      <span className="bha-quick-icon"><Icon size={17} /></span><span><strong>{item.label}</strong><small>{count} {unit}</small></span>
                      <span className="bha-quick-arrow">↗</span>
                    </button>;
                  })}
                </section>
              </div>
            )}

            {panel === 'identity' && <div className="bha-editor-card"><BrandDnaEditor dna={dnaOf(record)} onChange={saveDna} disabled={busy} /></div>}

            {panel === 'modules' && (
              <div className="bha-module-workspace">
                <div className="bha-module-intro"><div><span className="bha-section-kicker">DESIGN STUDIO ACCESS</span><p>Clients create in one editor. Enabled services unlock format families or specialized asset tools, guided by the brand identity.</p></div>
                  <span className="bha-count-chip">{enabled.length} / {modules.length} enabled</span></div>
                <div className="bha-module-list">
                  {modules.map((module) => {
                    const Icon = moduleIcon(module.id);
                    const gated = described && !module.enabled && !record.tools.includes(module.id);
                    return (
                      <article className={`bha-module-card${record.tools.includes(module.id) ? ' is-enabled' : ''}`} key={module.id}>
                        <div className="bha-module-head"><span className="bha-module-icon"><Icon size={17} /></span>
                          <div><h2>{module.name}</h2><p>{module.description}</p></div>
                          <label className="bha-module-check" title={record.tools.includes(module.id) ? 'Disable tool' : 'Enable tool'}>
                            <input type="checkbox" checked={record.tools.includes(module.id)} disabled={!module.available || busy} onChange={() => toggleTool(module.id)} />
                            <span />
                          </label>
                        </div>
                        {(gated || !module.available) && <p className="bha-module-warning">{!module.available ? 'This tool is not built yet.' : `Add ${module.capability} to Brand Identity to enable this tool.`}</p>}
                        {module.available && record.tools.includes(module.id) && <BrandModuleEditor module={module}
                          config={moduleConfigOf(config.modules, module.id)} onChange={(next) => saveModule(module.id, next)} disabled={busy} />}
                      </article>
                    );
                  })}
                </div>
                {unserved > 0 && <p className="bha-note">{unserved} tool{unserved === 1 ? '' : 's'} need a matching system in Brand Identity.</p>}
              </div>
            )}

            {panel === 'rules' && <div className="bha-editor-card"><BrandRulesEditor rules={rules} values={brandValues} onChange={saveRules} disabled={busy} /></div>}

            {panel === 'projects' && (
              <div className="bha-project-workspace">
                <section className="bha-preview-tools"><span className="bha-section-kicker">CLIENT PREVIEW</span><h2>Try Design Studio</h2>
                  <div className="bha-preview-tool-grid">{modules.filter((module) => module.id === 'brand-canvas' && designStudioServiceActive).map((module) => {
                    const Icon = moduleIcon(module.id);
                    return <button key={module.id} type="button" onClick={() => setTrying({ toolId: module.id })}><Icon size={17} /><span>Design Studio</span><span className="bha-open-arrow">↗</span></button>;
                  })}</div>
                </section>
                <section className="bha-saved-projects"><div className="bha-section-heading"><div><span className="bha-section-kicker">SAVED WORK</span><h2>Design projects</h2></div><span>{projects.data?.length ?? 0}</span></div>
                  {(projects.data ?? []).length === 0 ? <div className="bha-empty-projects"><Grid3x3 size={21} /><p>No designs saved yet</p><small>Projects made in client preview appear here.</small></div> :
                    <div className="bha-project-grid">{(projects.data ?? []).map((project) => {
                      const Icon = moduleIcon(project.toolId);
                      const document = project.toolId === 'brand-canvas' ? openedFrom(project) : undefined;
                      const artwork = document ? designSvg(document, (assetId) => api.downloadPath(assetId)) : undefined;
                      return <button key={project.id} type="button" className="bha-project-card" onClick={() => setTrying({ toolId: project.toolId, project })}>
                        <span className={`bha-project-thumb${artwork ? ' has-artwork' : ''}`}>{artwork ? <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: artwork }} /> : <Icon size={23} />}</span><span className="bha-project-copy"><strong>{project.name}</strong><small>{modules.find((module) => module.id === project.toolId)?.name ?? project.toolId}</small></span><span className="bha-project-date">{new Date(project.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
                      </button>;
                    })}</div>}
                </section>
              </div>
            )}
          </div>
        </main>

        <aside className="bha-inspector" aria-label="Brand Hub details">
          <div className="bha-inspector-head"><span>INSPECTOR</span><span className="bha-live-dot" /></div>
          <section className="bha-inspector-card"><span className="bha-section-kicker">CLIENT ACCESS</span>
            <div className="bha-inspector-status"><span className={`bha-status-light is-${record.status}`} /><strong>{record.status}</strong></div>
            <p>{record.paid ? 'Included in paid service' : 'Manually controlled access'}</p>
          </section>
          <section className="bha-inspector-section"><span className="bha-section-kicker">WORKSPACE CONTENTS</span>
            <div><span>Approved assets</span><strong>{hub.data.approvedAssets ?? 0}</strong></div>
            <div><span>Brand values</span><strong>{hub.data.brandValues ?? 0}</strong></div>
            <div><span>Enabled tools</span><strong>{enabled.length}</strong></div>
            <div><span>Saved designs</span><strong>{projects.data?.length ?? 0}</strong></div>
          </section>
          <section className="bha-inspector-section"><span className="bha-section-kicker">BRAND SYSTEMS</span>
            {systems.length ? systems.map((system) => <span className="bha-system-chip" key={system}>{system}</span>) : <p>No systems described yet.</p>}
          </section>
          <div className="bha-inspector-bottom"><span className="bha-live-dot" />Changes save automatically</div>
        </aside>
      </div>

      <footer className="bha-statusbar"><span><span className="bha-live-dot" />Brand Hub workspace</span><span>{enabled.length} tools enabled <i /> {hub.data.approvedAssets ?? 0} approved assets <i /> {hub.data.brandValues ?? 0} brand values</span></footer>
    </section>
  );
}
