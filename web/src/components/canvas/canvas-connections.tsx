import { recipeConnectionPort, recipeTargetAnchor } from "@/lib/canvas/canvas-character-recipe";
import { CHARACTER_RECIPE_NODE_TYPE } from "@/types/canvas";
import { LOCAL_FUSION_NODE_TYPE, FUSION_PATCH_PORT, fusionConnectionPort, fusionTargetAnchor } from "@/lib/canvas/canvas-fusion-ports";
import { memo, type MouseEvent as ReactMouseEvent } from "react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasConnection, CanvasNodeData, ConnectionHandle, Position } from "@/types/canvas";
import { connectionCurve, curvePath } from "@/lib/canvas/canvas-connection-geometry";
import { tableConnectionPort } from "@/lib/canvas/canvas-table-port";

export const ConnectionPath = memo(function ConnectionPath({
    connection,
    from,
    to,
    active,
    highlighted,
    justConnected = false,
    onSelect,
    onContextMenu,
}: {
    connection: CanvasConnection;
    from: CanvasNodeData;
    to: CanvasNodeData;
    active: boolean;
    highlighted?: boolean;
    justConnected?: boolean;
    onSelect: (connectionId: string) => void;
    onContextMenu?: (event: ReactMouseEvent<SVGPathElement>, connectionId: string) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const pathD = curvePath(connectionCurve(connection, from, to));

    return (
        <g data-connection-paths={connection.id}>
            <path
                data-connection-id={connection.id}
                d={pathD}
                stroke="transparent"
                strokeWidth="16"
                fill="none"
                style={{ cursor: "pointer", pointerEvents: "stroke" }}
                onClick={(event) => {
                    event.stopPropagation();
                    onSelect(connection.id);
                }}
                onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onContextMenu?.(event, connection.id);
                }}
            />
            <path
                d={pathD}
                stroke={active || highlighted || justConnected ? theme.node.connectionHighlight : theme.node.muted}
                strokeWidth={active || justConnected ? 3 : 2}
                strokeOpacity={active || highlighted || justConnected ? 1 : 0.82}
                fill="none"
                style={{ pointerEvents: "none" }}
            />
            {justConnected ? (
                <path
                    pathLength={100}
                    d={pathD}
                    stroke="#7efcd0"
                    strokeWidth={3.4}
                    strokeLinecap="round"
                    fill="none"
                    className="bf-wire-flow"
                    style={{ pointerEvents: "none" }}
                />
            ) : null}
        </g>
    );
});

export function connectionDragNodeIds(handle: ConnectionHandle) {
    return handle.handleType === "source" && handle.sourceNodeIds?.length ? handle.sourceNodeIds : [handle.nodeId];
}

export function ActiveConnectionPath({ node, handle, mouseWorld, target, batchSnap }: { node?: CanvasNodeData; handle: ConnectionHandle; mouseWorld: Position; target?: CanvasNodeData; batchSnap?: Position }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    if (!node) return null;

    if (handle.batchPointer) {
        const x = node.position.x + node.width, y = node.position.y + node.height / 2;
        const end = batchSnap || mouseWorld, bend = Math.max(Math.abs(end.x - x) * 0.5, 50);
        return <path data-connection-preview={node.id} d={curvePath([{ x, y }, { x: x + bend, y }, { x: end.x - bend, y: end.y }, end])} stroke="#37d39b" strokeWidth={batchSnap ? 2.5 : 2} strokeDasharray={batchSnap ? undefined : "6 4"} vectorEffect="non-scaling-stroke" fill="none" style={batchSnap ? { filter: "drop-shadow(0 0 4px rgba(55,211,155,0.55))" } : undefined} />;
    }
    const startX = handle.handleType === "source" ? node.position.x + node.width : mouseWorld.x;
    const startY = handle.handleType === "source" ? node.position.y + node.height / 2 : mouseWorld.y;
    const ownTarget = node.type === CHARACTER_RECIPE_NODE_TYPE ? recipeTargetAnchor(node, handle.portId) : node.type === LOCAL_FUSION_NODE_TYPE ? fusionTargetAnchor(node, handle.portId) : { x: node.position.x, y: node.position.y + node.height / 2 };
    const endX = handle.handleType === "source" ? mouseWorld.x : ownTarget.x;
    const channels = node.metadata?.tableInputChannels || [{ id: "input-1" }, { id: "input-2" }];
    const portOffset = node.type === "dxos:table" && handle.portId ? (Math.max(0, channels.findIndex((channel) => channel.id === handle.portId)) - (channels.length - 1) / 2) * 56 : 0;
    const endY = handle.handleType === "source" ? mouseWorld.y : ownTarget.y + portOffset;
    const snappedStartX = handle.handleType === "target" && target ? target.position.x + target.width : startX;
    const snappedStartY = handle.handleType === "target" && target ? target.position.y + target.height / 2 : startY;
    const fusionPort = target ? fusionConnectionPort(target, handle, mouseWorld, null) : undefined;
    const targetAnchor = target?.type === CHARACTER_RECIPE_NODE_TYPE ? recipeTargetAnchor(target, recipeConnectionPort(target, handle, mouseWorld, null)) : target?.type === LOCAL_FUSION_NODE_TYPE ? fusionTargetAnchor(target, fusionPort) : undefined;
    const snappedEndX = handle.handleType === "source" && target ? targetAnchor?.x ?? target.position.x : endX;
    const targetChannels = target?.metadata?.tableInputChannels || [{ id: "input-1" }, { id: "input-2" }];
    const targetPort = target ? tableConnectionPort(target, handle, mouseWorld, null) : undefined;
    const targetOffset = target?.type === "dxos:table" ? (Math.max(0, targetChannels.findIndex((channel) => channel.id === targetPort)) - (targetChannels.length - 1) / 2) * 56 : 0;
    const snappedEndY = handle.handleType === "source" && target ? targetAnchor?.y ?? target.position.y + target.height / 2 + targetOffset : endY;
    const distance = Math.abs(snappedEndX - snappedStartX);
    const patchTarget = handle.handleType === "source" ? target?.type === LOCAL_FUSION_NODE_TYPE && fusionPort === FUSION_PATCH_PORT : node.type === LOCAL_FUSION_NODE_TYPE && handle.portId === FUSION_PATCH_PORT;
    const pathD = `M ${snappedStartX} ${snappedStartY} C ${snappedStartX + distance * 0.5} ${snappedStartY}, ${snappedEndX + (patchTarget ? 1 : -1) * distance * 0.5} ${snappedEndY}, ${snappedEndX} ${snappedEndY}`;

    return <path data-connection-preview={node.id} d={pathD} stroke={theme.node.connectionHighlight} strokeWidth={target ? 2.5 : 2} fill="none" style={{ pointerEvents: "none", ...(target ? { filter: "drop-shadow(0 0 4px rgba(55,211,155,0.55))" } : {}) }} />;
}
