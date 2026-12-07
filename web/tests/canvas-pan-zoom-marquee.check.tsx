import assert from "node:assert/strict";
import fs from "node:fs";
import React, { act, createRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { InfiniteCanvas } from "../src/components/canvas/infinite-canvas";
import { useCanvasNavigationStore, wheelZoomFactor } from "../src/stores/use-canvas-navigation-store";
import type { ViewportTransform } from "../src/types/canvas";

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const fire = async (target: EventTarget, event: Event) => {
    await act(async () => {
        target.dispatchEvent(event);
        await tick();
    });
};
const pointer = (type: string, init: PointerEventInit = {}) =>
    new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1, clientX: 200, clientY: 160, ...init });

async function main() {
    useCanvasNavigationStore.getState().setSensitivity(50);

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const ref = createRef<HTMLDivElement>();

    let viewport: ViewportTransform = { x: 40, y: 60, k: 1 };
    let toolState: "select" | "pan" = "pan";
    let setToolExternal: (next: "select" | "pan") => void = () => {};
    let allowSelectionDrag = false;
    let marqueeEvents: Array<{ ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = [];
    let deselectCount = 0;
    let nodeMouseDownCount = 0;
    let cutStartCount = 0;
    let clearCutExternal: () => void = () => {};

    function Harness() {
        const [v, setV] = useState(viewport);
        const [tool, setTool] = useState<"select" | "pan">(toolState);
        const [cutting, setCutting] = useState(false);
        clearCutExternal = () => setCutting(false);
        setToolExternal = (next) => {
            toolState = next;
            setTool(next);
        };
        return (
            <InfiniteCanvas
                containerRef={ref}
                viewport={v}
                tool={tool}
                isCuttingConnections={cutting}
                onViewportChange={(next) => {
                    viewport = next;
                    setV(next);
                }}
                canStartSelectionDrag={() => allowSelectionDrag}
                onCanvasMouseDown={(event) => {
                    marqueeEvents.push({ ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey });
                }}
                onCanvasDeselect={() => {
                    deselectCount += 1;
                }}
                onConnectionCutStart={() => {
                    cutStartCount += 1;
                    setCutting(true);
                    return true;
                }}
            >
                <div
                    data-node-id="node-1"
                    onMouseDown={() => {
                        nodeMouseDownCount += 1;
                    }}
                >
                    <textarea data-test-editor />
                    <div data-node-scroll data-test-scroll />
                </div>
                <div data-canvas-overlay className="ant-popover" data-test-popover>
                    popover
                </div>
            </InfiniteCanvas>
        );
    }

    await act(async () => {
        root.render(<Harness />);
        await tick();
    });

    const container = ref.current!;
    container.getBoundingClientRect = () => ({
        left: 10,
        top: 20,
        right: 1010,
        bottom: 820,
        x: 10,
        y: 20,
        width: 1000,
        height: 800,
        toJSON: () => {},
    });

    try {
        // 1. Default pan mode: resting cursor is default (doesn't leak grab onto nodes/inputs); left-drag pans with grabbing cursor.
        {
            const start = { ...viewport };
            assert.equal(container.style.cursor, "");
            await fire(container, pointer("pointerdown", { clientX: 200, clientY: 160 }));
            assert.equal(container.style.cursor, "grabbing");
            await fire(window, pointer("pointermove", { clientX: 280, clientY: 210 }));
            await fire(window, pointer("pointerup", { buttons: 0, clientX: 280, clientY: 210 }));
            assert.equal(container.style.cursor, "");
            assert.equal(viewport.x, start.x + 80);
            assert.equal(viewport.y, start.y + 50);
            assert.equal(marqueeEvents.length, 0);
            assert.equal(deselectCount, 0);
            console.log("PASS 1: plain left-drag on blank canvas pans smoothly with grabbing cursor and no idle grab leak");
        }

        // 2. Plain left-click on blank canvas (without drag) triggers deselect.
        {
            const start = { ...viewport };
            await fire(container, pointer("pointerdown", { clientX: 200, clientY: 160 }));
            await fire(window, pointer("pointerup", { buttons: 0, clientX: 200, clientY: 160 }));
            assert.deepEqual(viewport, start);
            assert.equal(deselectCount, 1);
            console.log("PASS 2: plain left-click on blank canvas deselects without moving viewport");
        }

        // 3. Ctrl+Left on blank canvas starts marquee (and shows crosshair cursor), does NOT pan.
        {
            const start = { ...viewport };
            await fire(window, new KeyboardEvent("keydown", { key: "Control", ctrlKey: true, bubbles: true }));
            assert.equal(container.style.cursor, "crosshair");
            await fire(container, pointer("pointerdown", { ctrlKey: true, clientX: 240, clientY: 200 }));
            await fire(window, pointer("pointermove", { ctrlKey: true, clientX: 340, clientY: 300 }));
            await fire(window, pointer("pointerup", { buttons: 0, ctrlKey: true, clientX: 340, clientY: 300 }));
            await fire(window, new KeyboardEvent("keyup", { key: "Control", ctrlKey: false, bubbles: true }));
            assert.equal(container.style.cursor, "");
            assert.deepEqual(viewport, start);
            assert.equal(marqueeEvents.length, 1);
            assert.equal(marqueeEvents[0].ctrlKey, true);
            assert.equal(marqueeEvents[0].altKey, false);
            console.log("PASS 3: Ctrl+Left on blank canvas starts marquee instead of panning");
        }

        // 4. Ctrl+Alt+Left prioritizes connection cutting over Ctrl+Left marquee and pan.
        {
            const start = { ...viewport };
            const marqueeBefore = marqueeEvents.length;
            await fire(container, pointer("pointerdown", { ctrlKey: true, altKey: true, clientX: 250, clientY: 220 }));
            await fire(window, pointer("pointerup", { buttons: 0, ctrlKey: true, altKey: true, clientX: 300, clientY: 260 }));
            await act(async () => {
                clearCutExternal();
                await tick();
            });
            assert.equal(cutStartCount, 1);
            assert.equal(marqueeEvents.length, marqueeBefore);
            assert.deepEqual(viewport, start);
            console.log("PASS 4: Ctrl+Alt+Left prioritizes connection cutting over marquee and pan");
        }

        // 5. Left-drag inside multi-selection bounds delegates to selection drag instead of pan.
        {
            allowSelectionDrag = true;
            const start = { ...viewport };
            const marqueeBefore = marqueeEvents.length;
            await fire(container, pointer("pointerdown", { clientX: 210, clientY: 170 }));
            await fire(window, pointer("pointermove", { clientX: 260, clientY: 220 }));
            await fire(window, pointer("pointerup", { buttons: 0, clientX: 260, clientY: 220 }));
            allowSelectionDrag = false;
            assert.deepEqual(viewport, start);
            assert.equal(marqueeEvents.length, marqueeBefore + 1);
            console.log("PASS 5: left-drag inside multi-selection bounds delegates to selection drag");
        }

        // 6. Plain left-click/drag on a node never pans or triggers background marquee.
        {
            const nodeEl = host.querySelector<HTMLElement>('[data-node-id="node-1"]')!;
            const start = { ...viewport };
            const marqueeBefore = marqueeEvents.length;
            await fire(nodeEl, pointer("pointerdown", { clientX: 120, clientY: 120 }));
            await fire(nodeEl, new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
            await fire(window, pointer("pointermove", { clientX: 180, clientY: 150 }));
            await fire(window, pointer("pointerup", { buttons: 0, clientX: 180, clientY: 150 }));
            assert.deepEqual(viewport, start);
            assert.equal(nodeMouseDownCount, 1);
            assert.equal(marqueeEvents.length, marqueeBefore);
            console.log("PASS 6: left-click/drag on a node remains unaffected by pan mode");
        }

        // 7. Plain wheel zooms around mouse cursor world coordinate; Ctrl+wheel also zooms.
        {
            const start = { ...viewport };
            const mx = 310;
            const my = 240;
            const worldX = (mx - 10 - start.x) / start.k;
            const worldY = (my - 20 - start.y) / start.k;
            const ev = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100, clientX: mx, clientY: my });
            await fire(container, ev);
            assert.equal(ev.defaultPrevented, true);
            const expectedK = start.k * wheelZoomFactor(-100);
            assert.ok(Math.abs(viewport.k - expectedK) < 1e-8);
            assert.ok(Math.abs((mx - 10 - viewport.x) / viewport.k - worldX) < 1e-8);
            assert.ok(Math.abs((my - 20 - viewport.y) / viewport.k - worldY) < 1e-8);

            const beforeCtrl = { ...viewport };
            const ctrlEv = new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: 100, clientX: mx, clientY: my });
            await fire(container, ctrlEv);
            assert.equal(ctrlEv.defaultPrevented, true);
            assert.ok(viewport.k < beforeCtrl.k);
            console.log("PASS 7: plain wheel and Ctrl+wheel zoom around cursor world coordinate");
        }

        // 8. Scrollable focused editor & [data-node-scroll] keep native scroll on plain wheel, but Ctrl+wheel still zooms.
        {
            const editor = host.querySelector<HTMLTextAreaElement>("[data-test-editor]")!;
            Object.defineProperty(editor, "scrollHeight", { value: 400, configurable: true });
            Object.defineProperty(editor, "clientHeight", { value: 120, configurable: true });
            editor.focus();

            const beforeEditorWheel = { ...viewport };
            const plainEditorEv = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100, clientX: 200, clientY: 200 });
            await fire(editor, plainEditorEv);
            assert.equal(plainEditorEv.defaultPrevented, false);
            assert.deepEqual(viewport, beforeEditorWheel);

            const ctrlEditorEv = new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100, clientX: 200, clientY: 200 });
            await fire(editor, ctrlEditorEv);
            assert.equal(ctrlEditorEv.defaultPrevented, true);
            assert.ok(viewport.k > beforeEditorWheel.k);

            const scrollBox = host.querySelector<HTMLElement>("[data-test-scroll]")!;
            Object.defineProperty(scrollBox, "scrollHeight", { value: 400, configurable: true });
            Object.defineProperty(scrollBox, "clientHeight", { value: 120, configurable: true });
            const beforeScrollBox = { ...viewport };
            const scrollEv = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100, clientX: 200, clientY: 200 });
            await fire(scrollBox, scrollEv);
            assert.equal(scrollEv.defaultPrevented, false);
            assert.deepEqual(viewport, beforeScrollBox);

            const popover = host.querySelector<HTMLElement>("[data-test-popover]")!;
            const popEv = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100, clientX: 200, clientY: 200 });
            await fire(popover, popEv);
            assert.equal(popEv.defaultPrevented, false);
            assert.deepEqual(viewport, beforeScrollBox);
            console.log("PASS 8: focused scrollable editor, node scroll area, and popover preserve native wheel");
        }

        // 9. Toggling left toolbar to select mode restores plain left-drag marquee while Space/middle still pan.
        {
            await act(async () => {
                setToolExternal("select");
                await tick();
            });
            const start = { ...viewport };
            const marqueeBefore = marqueeEvents.length;
            await fire(container, pointer("pointerdown", { clientX: 150, clientY: 150 }));
            await fire(window, pointer("pointerup", { buttons: 0, clientX: 220, clientY: 210 }));
            assert.deepEqual(viewport, start);
            assert.equal(marqueeEvents.length, marqueeBefore + 1);

            await fire(container, pointer("pointerdown", { button: 1, buttons: 4, clientX: 150, clientY: 150 }));
            await fire(window, pointer("pointermove", { buttons: 4, clientX: 190, clientY: 180 }));
            await fire(window, pointer("pointerup", { button: 1, buttons: 0, clientX: 190, clientY: 180 }));
            assert.equal(viewport.x, start.x + 40);
            assert.equal(viewport.y, start.y + 30);
            console.log("PASS 9: Scheme A toolbar toggle to select mode works cleanly with middle-click pan");
        }

        // 10. Verify project.tsx & canvas-toolbar.tsx Scheme B wiring invariants (fixed pan + Ctrl+Left marquee, no toolbar toggle).
        {
            const projectSrc = fs.readFileSync("src/pages/canvas/project.tsx", "utf8");
            const toolbarSrc = fs.readFileSync("src/components/canvas/canvas-toolbar.tsx", "utf8");
            assert.ok(!projectSrc.includes("canvasTool"), "project.tsx must not maintain a select/pan toggle state");
            assert.ok(!toolbarSrc.includes("tool-select") && !toolbarSrc.includes("tool-pan"), "canvas-toolbar.tsx must not render select/pan toggle");
            assert.ok(
                projectSrc.includes("const additive = event.shiftKey;"),
                "Ctrl+Left marquee must start a fresh selection unless Shift is held",
            );
            assert.ok(projectSrc.includes("canStartSelectionDrag="), "InfiniteCanvas must receive canStartSelectionDrag");
            console.log("PASS 10: Scheme B locks pan + Ctrl+Left marquee and removes toolbar select/pan toggle");
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
}

void main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
