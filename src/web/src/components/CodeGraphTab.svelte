<script lang="ts">
  import { onMount } from 'svelte';
  import {
    ArrowDownLeft,
    ArrowUpRight,
    FileCode2,
    GitFork,
    List,
    Maximize2,
    RefreshCw,
    ScanSearch,
    Search,
    X,
    ZoomIn,
    ZoomOut
  } from '@lucide/svelte';
  import type { CodeGraphEdge, CodeGraphNode, CodeGraphSnapshot } from '../../../shared/types.js';
  import { api } from '../lib/api.js';

  interface PositionedNode {
    node: CodeGraphNode;
    x: number;
    y: number;
    radius: number;
    color: string;
  }

  interface ClusterBox {
    group: string;
    x: number;
    y: number;
    width: number;
    height: number;
    count: number;
    color: string;
  }

  const GROUP_PALETTE = [
    '#2563eb',
    '#0d9488',
    '#d97706',
    '#7c3aed',
    '#dc2626',
    '#059669',
    '#0284c7',
    '#db2777'
  ] as const;

  let snapshot = $state<CodeGraphSnapshot | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let scanning = $state(false);
  let fetchError = $state<string | null>(null);
  let actionNotice = $state<string | null>(null);

  let viewMode = $state<'graph' | 'list'>('graph');
  let searchQuery = $state('');
  let groupFilter = $state('all');
  let kindFilter = $state<'all' | CodeGraphNode['kind']>('all');
  let selectedNodeId = $state<string | null>(null);

  // Interactive SVG viewport pan/zoom state
  let zoom = $state(1);
  let panX = $state(0);
  let panY = $state(0);
  let dragging = $state(false);
  let dragStartX = $state(0);
  let dragStartY = $state(0);
  let dragOriginX = $state(0);
  let dragOriginY = $state(0);

  const allNodes = $derived(snapshot?.nodes ?? []);
  const allEdges = $derived(snapshot?.edges ?? []);
  const allGroups = $derived(snapshot?.groups ?? []);

  const groupColorMap = $derived.by(() => {
    const map = new Map<string, string>();
    allGroups.forEach((group, idx) => {
      map.set(group, GROUP_PALETTE[idx % GROUP_PALETTE.length]);
    });
    return map;
  });

  const filteredNodes = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    return allNodes.filter((node) => {
      if (groupFilter !== 'all' && node.group !== groupFilter) return false;
      if (kindFilter !== 'all' && node.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        node.label.toLowerCase().includes(q) ||
        node.path.toLowerCase().includes(q) ||
        node.group.toLowerCase().includes(q) ||
        node.exports.some((exp) => exp.toLowerCase().includes(q))
      );
    });
  });

  const visibleNodeIdSet = $derived(new Set(filteredNodes.map((n) => n.id)));

  const filteredEdges = $derived.by(() => {
    return allEdges.filter(
      (edge) => visibleNodeIdSet.has(edge.source) && visibleNodeIdSet.has(edge.target)
    );
  });

  const selectedNode = $derived(
    selectedNodeId ? allNodes.find((n) => n.id === selectedNodeId) ?? null : null
  );

  const selectedOutgoing = $derived.by(() => {
    if (!selectedNode) return [] as CodeGraphNode[];
    const nodeById = new Map(allNodes.map((n) => [n.id, n]));
    return allEdges
      .filter((e) => e.source === selectedNode.id)
      .map((e) => nodeById.get(e.target))
      .filter((n): n is CodeGraphNode => Boolean(n));
  });

  const selectedIncoming = $derived.by(() => {
    if (!selectedNode) return [] as CodeGraphNode[];
    const nodeById = new Map(allNodes.map((n) => [n.id, n]));
    return allEdges
      .filter((e) => e.target === selectedNode.id)
      .map((e) => nodeById.get(e.source))
      .filter((n): n is CodeGraphNode => Boolean(n));
  });

  const relatedNodeIds = $derived.by(() => {
    const set = new Set<string>();
    if (!selectedNode) return set;
    set.add(selectedNode.id);
    for (const n of selectedOutgoing) set.add(n.id);
    for (const n of selectedIncoming) set.add(n.id);
    return set;
  });

  const topHubNodes = $derived.by(() => {
    return [...filteredNodes]
      .sort((a, b) => b.inDegree + b.outDegree - (a.inDegree + a.outDegree) || b.lines - a.lines)
      .slice(0, 6);
  });

  const hasActiveFilters = $derived(
    Boolean(searchQuery.trim()) || groupFilter !== 'all' || kindFilter !== 'all'
  );

  // Deterministic clustered layout for fast, crisp SVG rendering
  const graphLayout = $derived.by(() => {
    const byGroup = new Map<string, CodeGraphNode[]>();
    for (const node of filteredNodes) {
      const list = byGroup.get(node.group) ?? [];
      list.push(node);
      byGroup.set(node.group, list);
    }

    const sortedGroups = [...byGroup.entries()].sort(
      (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])
    );

    const cellW = 152;
    const cellH = 74;
    const padX = 28;
    const padTop = 44;
    const padBottom = 24;
    const clusterGap = 36;
    const canvasPad = 36;

    const clusterMeta = sortedGroups.map(([group, nodes]) => {
      const sorted = [...nodes].sort(
        (a, b) => b.inDegree + b.outDegree - (a.inDegree + a.outDegree) || a.label.localeCompare(b.label)
      );
      const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(sorted.length))));
      const rows = Math.ceil(sorted.length / cols);
      const width = padX * 2 + cols * cellW;
      const height = padTop + rows * cellH + padBottom;
      return { group, nodes: sorted, cols, rows, width, height };
    });

    const maxRowWidth = Math.max(960, Math.min(1800, clusterMeta.length > 4 ? 1480 : 1120));
    const positionedNodes: PositionedNode[] = [];
    const clusterBoxes: ClusterBox[] = [];

    let cursorX = canvasPad;
    let cursorY = canvasPad;
    let currentRowHeight = 0;
    let maxRight = 840;

    for (const cluster of clusterMeta) {
      if (cursorX > canvasPad && cursorX + cluster.width > maxRowWidth) {
        cursorX = canvasPad;
        cursorY += currentRowHeight + clusterGap;
        currentRowHeight = 0;
      }

      const color = groupColorMap.get(cluster.group) ?? GROUP_PALETTE[0];
      clusterBoxes.push({
        group: cluster.group,
        x: cursorX,
        y: cursorY,
        width: cluster.width,
        height: cluster.height,
        count: cluster.nodes.length,
        color
      });

      cluster.nodes.forEach((node, idx) => {
        const col = idx % cluster.cols;
        const row = Math.floor(idx / cluster.cols);
        const degree = node.inDegree + node.outDegree;
        const radius = Math.min(20, Math.max(10, 10 + Math.sqrt(degree) * 2.4));
        const x = cursorX + padX + col * cellW + cellW / 2;
        const y = cursorY + padTop + row * cellH + cellH / 2 - 6;
        positionedNodes.push({ node, x, y, radius, color });
      });

      maxRight = Math.max(maxRight, cursorX + cluster.width + canvasPad);
      currentRowHeight = Math.max(currentRowHeight, cluster.height);
      cursorX += cluster.width + clusterGap;
    }

    const totalHeight = Math.max(520, cursorY + currentRowHeight + canvasPad);
    const nodePosMap = new Map(positionedNodes.map((p) => [p.node.id, p]));

    return {
      width: maxRight,
      height: totalHeight,
      nodes: positionedNodes,
      clusters: clusterBoxes,
      nodePosMap
    };
  });

  function edgePath(edge: CodeGraphEdge): string | null {
    const src = graphLayout.nodePosMap.get(edge.source);
    const dst = graphLayout.nodePosMap.get(edge.target);
    if (!src || !dst) return null;
    const dx = dst.x - src.x;
    const dy = dst.y - src.y;
    const dist = Math.hypot(dx, dy) || 1;
    const offset = Math.min(48, dist * 0.14);
    const cx = (src.x + dst.x) / 2 - (dy / dist) * offset;
    const cy = (src.y + dst.y) / 2 + (dx / dist) * offset;
    return `M ${src.x.toFixed(1)} ${src.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${dst.x.toFixed(1)} ${dst.y.toFixed(1)}`;
  }

  function truncateLabel(label: string, max = 18): string {
    if (label.length <= max) return label;
    return `${label.slice(0, max - 2)}..`;
  }

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatTime(ts?: number): string {
    if (!ts) return '-';
    return new Date(ts).toLocaleString([], {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function resetView() {
    zoom = 1;
    panX = 0;
    panY = 0;
  }

  function zoomIn() {
    zoom = Math.min(2.4, Number((zoom + 0.2).toFixed(2)));
  }

  function zoomOut() {
    zoom = Math.max(0.4, Number((zoom - 0.2).toFixed(2)));
  }

  function clearFilters() {
    searchQuery = '';
    groupFilter = 'all';
    kindFilter = 'all';
  }

  function handlePointerDown(event: PointerEvent) {
    if ((event.target as HTMLElement)?.closest('[data-graph-node="true"]')) return;
    dragging = true;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    dragOriginX = panX;
    dragOriginY = panY;
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  }

  function handlePointerMove(event: PointerEvent) {
    if (!dragging) return;
    panX = dragOriginX + (event.clientX - dragStartX) / zoom;
    panY = dragOriginY + (event.clientY - dragStartY) / zoom;
  }

  function handlePointerUp() {
    dragging = false;
  }

  function selectNode(id: string) {
    selectedNodeId = selectedNodeId === id ? null : id;
  }

  function handleNodeKeydown(event: KeyboardEvent, id: string) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectNode(id);
    }
  }

  async function loadGraph() {
    if (snapshot) refreshing = true;
    else loading = true;
    fetchError = null;
    try {
      snapshot = await api.getCodeGraph();
      if (selectedNodeId && !snapshot.nodes.some((n) => n.id === selectedNodeId)) {
        selectedNodeId = null;
      }
    } catch (err) {
      fetchError = err instanceof Error ? err.message : 'Failed to load workspace code graph.';
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  async function handleScanWorkspace() {
    scanning = true;
    fetchError = null;
    actionNotice = null;
    try {
      snapshot = await api.scanCodeGraph();
      actionNotice = `Workspace scanned: ${snapshot.nodes.length} nodes and ${snapshot.edges.length} import edges saved to graphify-out/graph.json.`;
      if (selectedNodeId && !snapshot.nodes.some((n) => n.id === selectedNodeId)) {
        selectedNodeId = null;
      }
    } catch (err) {
      fetchError = err instanceof Error ? err.message : 'Failed to scan workspace code graph.';
    } finally {
      scanning = false;
    }
  }

  onMount(() => {
    void loadGraph();
  });
</script>

<section class="space-y-4">
  <div class="panel space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="space-y-1 min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="section-title">Workspace Code Graph</h2>
          {#if snapshot}
            <span class="tag mono">
              {snapshot.source === 'graphify_json' ? 'graphify-out/graph.json' : 'Built-in Scanner'}
            </span>
          {/if}
        </div>
        <p class="section-desc">
          Inspect scanned files, folder clusters, exported symbols, and relative import relationships generated by Graphify or the workspace scanner.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn btn-primary btn-sm min-h-11 gap-1.5"
          onclick={handleScanWorkspace}
          disabled={scanning || loading}
        >
          <ScanSearch size={15} class={scanning ? 'animate-pulse' : ''} />
          <span>{scanning ? 'Scanning...' : 'Scan Workspace'}</span>
        </button>

        <button
          type="button"
          class="btn btn-ghost btn-sm min-h-11 gap-1.5"
          onclick={loadGraph}
          disabled={refreshing || loading || scanning}
        >
          <RefreshCw size={15} class={refreshing ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>
    </div>

    {#if fetchError}
      <div class="banner banner-err" role="alert">{fetchError}</div>
    {/if}

    {#if actionNotice}
      <div class="banner banner-ok" role="status">{actionNotice}</div>
    {/if}

    {#if snapshot?.error}
      <div class="banner banner-warn">{snapshot.error}</div>
    {/if}

    {#if snapshot}
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <div class="stat-tile">
          <div class="stat-label">Scanned Nodes</div>
          <div class="stat-val mono">
            {filteredNodes.length}{#if hasActiveFilters} / {allNodes.length}{/if}
          </div>
        </div>
        <div class="stat-tile">
          <div class="stat-label">Import Edges</div>
          <div class="stat-val mono">
            {filteredEdges.length}{#if hasActiveFilters} / {allEdges.length}{/if}
          </div>
        </div>
        <div class="stat-tile">
          <div class="stat-label">Folder Clusters</div>
          <div class="stat-val mono">{allGroups.length}</div>
        </div>
        <div class="stat-tile">
          <div class="stat-label">Last Scanned</div>
          <div class="stat-val mono">{formatTime(snapshot.scannedAt)}</div>
        </div>
      </div>

      <div class="text-xs text-secondary mono truncate" title={snapshot.workspaceDir}>
        Workspace: {snapshot.workspaceDir}
      </div>
    {/if}

    <!-- Filter bar + View toggle -->
    <div class="flex flex-col md:flex-row md:items-center gap-2.5 pt-1">
      <div class="relative flex-1 min-w-0">
        <Search size={15} class="search-icon" aria-hidden="true" />
        <label for="graph-search" class="sr-only">Search code graph nodes</label>
        <input
          id="graph-search"
          type="search"
          class="input input-bordered w-full min-h-11 pl-9 text-sm"
          bind:value={searchQuery}
          placeholder="Filter by filename, path, folder, or exported symbol..."
        />
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <label for="graph-group-filter" class="sr-only">Filter by folder group</label>
        <select
          id="graph-group-filter"
          class="select select-bordered min-h-11 text-sm"
          bind:value={groupFilter}
        >
          <option value="all">All groups ({allGroups.length})</option>
          {#each allGroups as group (group)}
            <option value={group}>{group}</option>
          {/each}
        </select>

        <label for="graph-kind-filter" class="sr-only">Filter by file type</label>
        <select
          id="graph-kind-filter"
          class="select select-bordered min-h-11 text-sm"
          bind:value={kindFilter}
        >
          <option value="all">All types</option>
          <option value="ts">TypeScript (.ts)</option>
          <option value="svelte">Svelte (.svelte)</option>
          <option value="js">JavaScript (.js)</option>
          <option value="py">Python (.py)</option>
          <option value="go">Go (.go)</option>
          <option value="other">Other</option>
        </select>

        {#if hasActiveFilters}
          <button
            type="button"
            class="btn btn-ghost btn-sm min-h-11 gap-1"
            onclick={clearFilters}
          >
            <X size={14} />
            <span>Reset</span>
          </button>
        {/if}

        <div class="join" role="group" aria-label="Code graph display mode">
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item gap-1.5 ${viewMode === 'graph' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (viewMode = 'graph')}
            aria-pressed={viewMode === 'graph'}
          >
            <GitFork size={14} />
            <span>Graph</span>
          </button>
          <button
            type="button"
            class={`btn btn-sm min-h-11 join-item gap-1.5 ${viewMode === 'list' ? 'btn-primary' : 'btn-outline'}`}
            onclick={() => (viewMode = 'list')}
            aria-pressed={viewMode === 'list'}
          >
            <List size={14} />
            <span>List</span>
          </button>
        </div>
      </div>
    </div>
  </div>

  {#if loading && !snapshot}
    <div class="panel flex items-center gap-3 text-sm text-secondary py-8 justify-center">
      <span class="loading loading-spinner loading-sm text-primary" aria-hidden="true"></span>
      <span>Scanning workspace modules and dependencies...</span>
    </div>
  {:else if filteredNodes.length === 0}
    <div class="panel py-8 text-center space-y-3">
      <p class="text-sm text-secondary">
        {#if hasActiveFilters}
          No scanned nodes match the current search or filter criteria.
        {:else}
          No source files were found in this workspace yet. Run Scan Workspace or ask Gemini to run the graphify skill.
        {/if}
      </p>
      <div class="flex flex-wrap justify-center gap-2">
        {#if hasActiveFilters}
          <button type="button" class="btn btn-outline min-h-11" onclick={clearFilters}>
            Clear Filters
          </button>
        {:else}
          <button type="button" class="btn btn-primary min-h-11 gap-1.5" onclick={handleScanWorkspace}>
            <ScanSearch size={15} />
            <span>Scan Workspace</span>
          </button>
        {/if}
      </div>
    </div>
  {:else}
    <div class="graph-layout-grid">
      <!-- Main Graph Canvas or List View -->
      <div class="panel p-0 overflow-hidden min-w-0">
        {#if viewMode === 'graph'}
          <div class="canvas-toolbar">
            <div class="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                class="btn btn-ghost btn-xs min-h-9 min-w-9"
                onclick={zoomOut}
                aria-label="Zoom out"
                title="Zoom out"
              >
                <ZoomOut size={15} />
              </button>
              <span class="mono text-xs px-1.5">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                class="btn btn-ghost btn-xs min-h-9 min-w-9"
                onclick={zoomIn}
                aria-label="Zoom in"
                title="Zoom in"
              >
                <ZoomIn size={15} />
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs min-h-9 gap-1 px-2"
                onclick={resetView}
                title="Reset pan and zoom"
              >
                <Maximize2 size={13} />
                <span>Reset</span>
              </button>
            </div>

            <div class="text-xs text-secondary hidden sm:block">
              Drag background to pan. Click a node to highlight imports.
            </div>
          </div>

          <div
            class="svg-viewport"
            class:is-dragging={dragging}
            role="region"
            aria-label="Interactive module dependency graph"
            onpointerdown={handlePointerDown}
            onpointermove={handlePointerMove}
            onpointerup={handlePointerUp}
            onpointercancel={handlePointerUp}
          >
            <svg
              class="graph-svg"
              viewBox={`0 0 ${graphLayout.width} ${graphLayout.height}`}
              preserveAspectRatio="xMidYMin meet"
            >
              <g transform={`translate(${panX * zoom}, ${panY * zoom}) scale(${zoom})`}>
                <!-- Cluster boxes -->
                {#each graphLayout.clusters as box (box.group)}
                  <g>
                    <rect
                      x={box.x}
                      y={box.y}
                      width={box.width}
                      height={box.height}
                      rx="12"
                      class="cluster-rect"
                      stroke={box.color}
                    />
                    <text x={box.x + 14} y={box.y + 24} class="cluster-title" fill={box.color}>
                      {box.group} ({box.count})
                    </text>
                  </g>
                {/each}

                <!-- Dependency edges -->
                {#each filteredEdges as edge (`${edge.source}->${edge.target}`)}
                  {@const d = edgePath(edge)}
                  {#if d}
                    {@const isOutgoing = selectedNode && edge.source === selectedNode.id}
                    {@const isIncoming = selectedNode && edge.target === selectedNode.id}
                    {@const isHighlighted = Boolean(isOutgoing || isIncoming)}
                    {@const isDimmed = Boolean(selectedNode && !isHighlighted)}
                    <path
                      {d}
                      fill="none"
                      class="graph-edge"
                      class:edge-out={isOutgoing}
                      class:edge-in={isIncoming}
                      class:edge-dim={isDimmed}
                    />
                  {/if}
                {/each}

                <!-- Module nodes -->
                {#each graphLayout.nodes as item (item.node.id)}
                  {@const isSelected = selectedNode?.id === item.node.id}
                  {@const isDimmed = Boolean(selectedNode && !relatedNodeIds.has(item.node.id))}
                  <g
                    data-graph-node="true"
                    class="graph-node"
                    class:node-selected={isSelected}
                    class:node-dim={isDimmed}
                    transform={`translate(${item.x}, ${item.y})`}
                    role="button"
                    tabindex="0"
                    aria-label={`${item.node.path} (${item.node.inDegree} incoming, ${item.node.outDegree} outgoing)`}
                    aria-pressed={isSelected}
                    onclick={() => selectNode(item.node.id)}
                    onkeydown={(e) => handleNodeKeydown(e, item.node.id)}
                  >
                    <title>{item.node.path} ({item.node.lines} lines, {item.node.inDegree} in / {item.node.outDegree} out)</title>
                    {#if isSelected}
                      <circle r={item.radius + 5} class="node-ring" />
                    {/if}
                    <circle
                      r={item.radius}
                      fill={item.color}
                      class="node-circle"
                    />
                    <text y={item.radius + 14} text-anchor="middle" class="node-label">
                      {truncateLabel(item.node.label)}
                    </text>
                  </g>
                {/each}
              </g>
            </svg>
          </div>
        {:else}
          <div class="overflow-x-auto">
            <table class="table table-sm w-full">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Group</th>
                  <th>Type</th>
                  <th class="text-right">Lines</th>
                  <th class="text-right">In / Out</th>
                </tr>
              </thead>
              <tbody>
                {#each filteredNodes as node (node.id)}
                  {@const isSelected = selectedNode?.id === node.id}
                  <tr
                    class={`cursor-pointer hover:bg-base-200/70 ${isSelected ? 'bg-primary/10' : ''}`}
                    onclick={() => selectNode(node.id)}
                  >
                    <td>
                      <button
                        type="button"
                        class="text-left font-medium text-sm min-h-10 py-1 hover:underline"
                        onclick={(e) => {
                          e.stopPropagation();
                          selectNode(node.id);
                        }}
                      >
                        <div>{node.label}</div>
                        <div class="text-xs mono text-secondary">{node.path}</div>
                      </button>
                    </td>
                    <td><span class="tag mono text-xs">{node.group}</span></td>
                    <td class="mono text-xs uppercase">{node.kind}</td>
                    <td class="mono text-xs text-right">{node.lines}</td>
                    <td class="mono text-xs text-right">{node.inDegree} / {node.outDegree}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </div>

      <!-- Node Inspector Panel -->
      <aside class="panel space-y-4 min-w-0" aria-label="Selected node details">
        {#if selectedNode}
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 space-y-1">
              <div class="flex items-center gap-1.5">
                <FileCode2 size={16} class="text-primary shrink-0" />
                <h3 class="font-semibold text-sm truncate">{selectedNode.label}</h3>
              </div>
              <div class="text-xs mono text-secondary break-all">{selectedNode.path}</div>
            </div>
            <button
              type="button"
              class="btn btn-ghost btn-xs btn-square min-h-9 min-w-9"
              onclick={() => (selectedNodeId = null)}
              aria-label="Clear selected node"
            >
              <X size={15} />
            </button>
          </div>

          <div class="flex flex-wrap gap-1.5">
            <span class="tag mono">{selectedNode.group}</span>
            <span class="tag mono uppercase">{selectedNode.kind}</span>
            <span class="tag mono">{selectedNode.lines} lines</span>
            <span class="tag mono">{formatBytes(selectedNode.sizeBytes)}</span>
          </div>

          <div class="space-y-1.5">
            <h4 class="inspector-heading">Exported Symbols ({selectedNode.exports.length})</h4>
            {#if selectedNode.exports.length > 0}
              <div class="flex flex-wrap gap-1.5">
                {#each selectedNode.exports as symbol (symbol)}
                  <span class="symbol-chip mono">{symbol}</span>
                {/each}
              </div>
            {:else}
              <p class="text-xs text-secondary">No named exports detected in this file.</p>
            {/if}
          </div>

          <div class="space-y-1.5">
            <h4 class="inspector-heading inline-flex items-center gap-1">
              <ArrowUpRight size={13} />
              <span>Imports ({selectedOutgoing.length})</span>
            </h4>
            {#if selectedOutgoing.length > 0}
              <ul class="space-y-1">
                {#each selectedOutgoing as target (target.id)}
                  <li>
                    <button
                      type="button"
                      class="dep-link"
                      onclick={() => (selectedNodeId = target.id)}
                    >
                      <span class="font-medium truncate">{target.label}</span>
                      <span class="mono text-[11px] text-secondary truncate">{target.path}</span>
                    </button>
                  </li>
                {/each}
              </ul>
            {:else}
              <p class="text-xs text-secondary">No local workspace imports.</p>
            {/if}
          </div>

          <div class="space-y-1.5">
            <h4 class="inspector-heading inline-flex items-center gap-1">
              <ArrowDownLeft size={13} />
              <span>Imported By ({selectedIncoming.length})</span>
            </h4>
            {#if selectedIncoming.length > 0}
              <ul class="space-y-1">
                {#each selectedIncoming as source (source.id)}
                  <li>
                    <button
                      type="button"
                      class="dep-link"
                      onclick={() => (selectedNodeId = source.id)}
                    >
                      <span class="font-medium truncate">{source.label}</span>
                      <span class="mono text-[11px] text-secondary truncate">{source.path}</span>
                    </button>
                  </li>
                {/each}
              </ul>
            {:else}
              <p class="text-xs text-secondary">Not imported by any other scanned file.</p>
            {/if}
          </div>
        {:else}
          <div class="space-y-3">
            <div class="space-y-1">
              <h3 class="font-semibold text-sm">Node Inspector</h3>
              <p class="text-xs text-secondary">
                Select any node in the graph or list to inspect its exported symbols, outgoing imports, and incoming dependents.
              </p>
            </div>

            {#if topHubNodes.length > 0}
              <div class="space-y-1.5 pt-1">
                <h4 class="inspector-heading">Most Connected Modules</h4>
                <ul class="space-y-1">
                  {#each topHubNodes as hub (hub.id)}
                    <li>
                      <button
                        type="button"
                        class="dep-link"
                        onclick={() => (selectedNodeId = hub.id)}
                      >
                        <div class="flex items-center justify-between gap-2 w-full">
                          <span class="font-medium truncate">{hub.label}</span>
                          <span class="mono text-[11px] text-secondary shrink-0">
                            {hub.inDegree} in / {hub.outDegree} out
                          </span>
                        </div>
                        <span class="mono text-[11px] text-secondary truncate">{hub.path}</span>
                      </button>
                    </li>
                  {/each}
                </ul>
              </div>
            {/if}
          </div>
        {/if}
      </aside>
    </div>
  {/if}
</section>

<style>
  .text-secondary {
    color: var(--text-secondary);
  }

  .stat-tile {
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    min-width: 0;
  }

  .stat-label {
    font-size: 11px;
    color: var(--text-secondary);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .stat-val {
    font-size: 13px;
    font-weight: 600;
    margin-top: 2px;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .search-icon {
    position: absolute;
    left: 12px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--text-secondary);
    pointer-events: none;
  }

  .graph-layout-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
    align-items: start;
  }

  @media (min-width: 1280px) {
    .graph-layout-grid {
      grid-template-columns: minmax(0, 1fr) 320px;
    }
  }

  .canvas-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
  }

  .svg-viewport {
    position: relative;
    width: 100%;
    height: 560px;
    overflow: hidden;
    background: var(--bg-canvas);
    cursor: grab;
    touch-action: none;
  }

  .svg-viewport.is-dragging {
    cursor: grabbing;
  }

  .graph-svg {
    width: 100%;
    height: 100%;
    display: block;
    user-select: none;
  }

  .cluster-rect {
    fill: var(--bg-surface);
    fill-opacity: 0.65;
    stroke-width: 1.25;
    stroke-opacity: 0.4;
    stroke-dasharray: 5 4;
  }

  .cluster-title {
    font-size: 12px;
    font-weight: 600;
    font-family: 'IBM Plex Mono', ui-monospace, monospace;
  }

  .graph-edge {
    stroke: var(--border-control);
    stroke-width: 1.3;
    stroke-opacity: 0.55;
    transition: stroke-opacity 120ms ease, stroke-width 120ms ease;
  }

  .graph-edge.edge-out {
    stroke: var(--accent);
    stroke-width: 2.2;
    stroke-opacity: 0.95;
  }

  .graph-edge.edge-in {
    stroke: var(--status-ok);
    stroke-width: 2.2;
    stroke-opacity: 0.95;
  }

  .graph-edge.edge-dim {
    stroke-opacity: 0.1;
  }

  .graph-node {
    cursor: pointer;
    transition: opacity 120ms ease;
  }

  .graph-node:focus-visible {
    outline: none;
  }

  .graph-node:focus-visible .node-circle {
    stroke: var(--accent);
    stroke-width: 3;
  }

  .graph-node.node-dim {
    opacity: 0.24;
  }

  .node-circle {
    stroke: var(--bg-surface);
    stroke-width: 2;
  }

  .node-ring {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2.5;
  }

  .node-label {
    font-size: 11px;
    font-weight: 500;
    fill: var(--text-primary);
    font-family: 'IBM Plex Mono', ui-monospace, monospace;
    pointer-events: none;
  }

  .inspector-heading {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-secondary);
  }

  .symbol-chip {
    display: inline-flex;
    align-items: center;
    padding: 3px 8px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    font-size: 11.5px;
    color: var(--text-primary);
  }

  .dep-link {
    width: 100%;
    min-height: 44px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    gap: 2px;
    padding: 7px 10px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    text-align: left;
    font-size: 12.5px;
    color: var(--text-primary);
    cursor: pointer;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .dep-link:hover {
    border-color: var(--accent);
    background: var(--bg-surface);
  }
</style>
