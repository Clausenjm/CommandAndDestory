// Pointer-based drag & drop for the army grid. Works with mouse, touch and pen.
// Drag a card or squad and release over a slot, or click once to pick it up and click a slot to drop it.
import { useSyncExternalStore } from 'react';

export interface DragState {
    data: string; img?: string; label: string;
    x: number; y: number; over: number; // pointer position and the slot under it
    moved: boolean; // true once it is being dragged
    armed?: boolean; // picked up by a click: the next click on a slot drops it
    click?: () => void; // a plain click calls this instead of picking it up
}

let state: DragState | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(f => f());
let onDrop: (slot: number, data: string) => void = () => {};

export function useDrag() {
    return useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => state);
}

/** Register what happens when something is dropped on a slot. */
export function setDropHandler(fn: (slot: number, data: string) => void) { onDrop = fn; }

function slotAt(x: number, y: number) {
    const el = document.elementFromPoint(x, y)?.closest('[data-slot]') as HTMLElement | null;
    return el ? Number(el.dataset.slot) : -1;
}

function finish(x: number, y: number) {
    if (!state) return;
    const slot = slotAt(x, y);
    if (slot >= 0 && (state.moved || state.armed)) { const d = state.data; state = null; emit(); onDrop(slot, d); return; }
    if (state.moved) { state = null; emit(); return; } // dragged and released outside a slot: cancel
    if (state.click && !state.armed) { const f = state.click; state = null; emit(); f(); return; }
    // a plain click keeps it "picked up"; the next click on a slot drops it
    state = { ...state, armed: true };
}

window.addEventListener('pointermove', e => {
    if (!state) return;
    const moved = state.moved || (!state.armed && Math.hypot(e.clientX - state.x, e.clientY - state.y) > 6);
    state = { ...state, x: e.clientX, y: e.clientY, over: slotAt(e.clientX, e.clientY), moved };
    emit();
});
window.addEventListener('pointerup', e => finish(e.clientX, e.clientY));
window.addEventListener('keydown', e => { if (e.key === 'Escape' && state) { state = null; emit(); } });

/** Start dragging `data` from a pointerdown. Clicking the same thing again puts it down. */
export function startDrag(e: React.PointerEvent, data: string, label: string, img?: string, click?: () => void) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (state?.armed) { // already holding something: this click drops it (pointerup) or puts it back
        if (state.data === data) { state = null; emit(); }
        return;
    }
    state = { data, label, img, x: e.clientX, y: e.clientY, over: -1, moved: false, click };
    emit();
}

/** Picture that follows the pointer while dragging. */
export function DragGhost() {
    const d = useDrag();
    if (!d) return null;
    return (
        <div className="drag-ghost" style={{ left: d.x, top: d.y }}>
            {d.img ? <img src={d.img} alt="" /> : null}
            <span>{d.moved ? d.label : `${d.label}: click a spot`}</span>
        </div>
    );
}
