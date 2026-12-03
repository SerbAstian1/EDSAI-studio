import { Eye, EyeOff, Film, Image as ImageIcon, Type as TypeIcon, Shapes } from 'lucide-react';
import type { CanvasDocument, CanvasNode } from '../api.js';
import { layerRows } from './useEditor.js';

const TRACK_COLOURS: Record<CanvasNode['type'], string> = {
  text: 'type', image: 'image', shape: 'shape', logo: 'image',
  illustration: 'image', pattern: 'pattern', texture: 'pattern', group: 'group',
};

export function TimelinePanel({ doc, selection, onSelect, onToggleVisibility }: {
  doc: CanvasDocument;
  selection: readonly string[];
  onSelect: (id: string) => void;
  onToggleVisibility: (id: string) => void;
}) {
  const rows = layerRows(doc);
  const seconds = [0, 1, 2, 3, 4, 5, 6];

  return (
    <section className="cv-timeline" aria-label="Layer timeline">
      <header className="cv-timeline__head">
        <div className="cv-timeline__title"><Film size={14} /><strong>Timeline</strong><span className="mono">{rows.length} tracks</span></div>
        <div className="cv-timeline__tools" aria-label="Timeline legend">
          <span><TypeIcon size={12} /> Type</span>
          <span><Shapes size={12} /> Shape</span>
          <span><ImageIcon size={12} /> Assets</span>
        </div>
        <span className="cv-timeline__time mono">00:00:00</span>
      </header>

      <div className="cv-timeline__scroll">
        <div className="cv-timeline__ruler-row">
          <span className="cv-timeline__column-label">Layer</span>
          <div className="cv-timeline__ruler" aria-hidden="true">
            {seconds.map((second) => <span key={second}>{`00:${String(second).padStart(2, '0')}`}</span>)}
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="cv-timeline__empty">Add text, shapes, or assets to see their tracks here.</div>
        ) : rows.map(({ node, depth }) => (
          <div className={`cv-timeline__row${selection.includes(node.id) ? ' is-selected' : ''}${node.hidden ? ' is-hidden' : ''}`} key={node.id}>
            <div className="cv-timeline__layer" style={{ paddingLeft: 10 + depth * 14 }}>
              <button type="button" className="cv-timeline__visibility" aria-label={node.hidden ? `Show ${node.name}` : `Hide ${node.name}`}
                title={node.hidden ? 'Show layer' : 'Hide layer'} onClick={() => onToggleVisibility(node.id)}>
                {node.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button type="button" className="cv-timeline__name" aria-pressed={selection.includes(node.id)} onClick={() => onSelect(node.id)}>
                <span className={`cv-timeline__icon is-${TRACK_COLOURS[node.type]}`} aria-hidden="true" />
                <span>{node.name}</span>
              </button>
            </div>
            <div className="cv-timeline__lane" aria-label={`${node.name} track`}>
              <div className="cv-timeline__clip" data-kind={TRACK_COLOURS[node.type]} title={`${node.name} is present on this design page`} />
              <span className="cv-timeline__playhead" aria-hidden="true" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
