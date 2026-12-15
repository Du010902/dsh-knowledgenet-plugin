/** Plugin-owned screen-sized nodes and camera-facing dependency arrowheads. */
export function patchSpaceVisuals(source) {
  let code = source;
  const replace = (before, after) => {
    if (!code.includes(before)) throw new Error(`Space renderer changed: ${before.slice(0, 90)}`);
    code = code.replace(before, after);
  };
  const replaceRange = (first, next, value) => {
    const start = code.indexOf(first);
    const end = code.indexOf(next, start);
    if (start < 0 || end <= start) throw new Error("Missing space renderer section: " + first);
    code = code.slice(0, start) + value + code.slice(end);
  };
  code = 'import { trimConnection } from "../../../client/space-connectors.ts";\n' + code;
  replace("  ConeGeometry,", "  Shape, ShapeGeometry,");
  replace('private readonly nodeGeometry: SphereGeometry;', 'private readonly nodeGeometry: PlaneGeometry;');
  replace('private readonly arrowGeometry: ConeGeometry;', 'private readonly arrowGeometry: ShapeGeometry;');
  replace('this.nodeGeometry = new SphereGeometry(1, 24, 16);', 'this.nodeGeometry = new PlaneGeometry(2.9, 2.9);');
  replace('  private radiusAttribute: InstancedBufferAttribute | null = null;', '  private radiusAttribute: InstancedBufferAttribute | null = null;\n  private distanceAttribute: InstancedBufferAttribute | null = null;');
  replace('      nodes.geometry.setAttribute("aRadius", this.radiusAttribute);', '      nodes.geometry.setAttribute("aRadius", this.radiusAttribute);\n      this.distanceAttribute = new InstancedBufferAttribute(new Float32Array(count), 1);\n      nodes.geometry.setAttribute("aDistance", this.distanceAttribute);');
  replace('      this.dimAttribute = null;', '      this.dimAttribute = null;\n      this.distanceAttribute = null;');
  replace('  attribute float aRadius;', '  attribute float aRadius;\n  attribute float aDistance;\n  varying vec2 vNodePoint;\n  varying float vDistance;');
  replace('    vTint = instanceColor;', '    vTint = instanceColor;\n    vNodePoint = (uv - 0.5) * 2.9;\n    vDistance = aDistance;');
  replace('  uniform vec3 uRim;', '  varying vec2 vNodePoint;\n  varying float vDistance;\n  uniform vec3 uRim;');
  // Draw in screen pixels. One feathered pixel on each silhouette keeps near
  // and far nodes equally round, including at fractional display scales.
  replaceRange("    vec3 n = normalize(vViewNormal);", "    #include <colorspace_fragment>", `
    vec2 p = vNodePoint;
    float radius = length(p);
    float sd = (radius - 1.0) * vRadius;
    float aa = max(0.25, fwidth(sd) * 0.58);
    float cover = 1.0 - smoothstep(-aa, aa, sd);
    float halo = 1.0 - smoothstep(1.35 - aa, 1.35 + aa, sd);
    if (halo <= 0.001) discard;

    // Shade a small satin sphere. Keep the outline and highlight separate
    // from the state colour, including for the active and hovered nodes.
    float z = sqrt(max(0.0, 1.0 - dot(p, p)));
    float light = max(0.0, dot(vec3(p, z), normalize(vec3(-0.42, 0.64, 0.78))));
    float glint = max(0.0, 1.0 - length((p - vec2(-0.26, 0.36)) * vec2(1.35, 1.8)));
    vec3 base = mix(vTint, uBackground, 0.17 * vDistance + 0.075 * vDim);
    vec3 col = mix(base, uRim, 0.19 * (1.0 - light));
    col = mix(col, uHighlight, 0.075 * light + 0.27 * glint * glint);
    float rim = smoothstep(-1.35, -0.18, sd);
    vec3 rimColor = mix(mix(base, uRim, 0.38), uAccentStroke, vSelected);
    col = mix(col, rimColor, rim * 0.86);
    gl_FragColor = vec4(mix(uBackground, col, cover), halo);
`);
  replace('      this.nodes = nodes;', '      nodes.renderOrder = 4;\n      this.nodes = nodes;');
  replace('i === selected ? 1 : 0);', 'i === selected ? 1 : i === hover ? 0.85 : 0);');
  replace('const RING_GLOW_ALPHA = 0.06;', 'const RING_GLOW_ALPHA = 0.16;');
  replace(`        const basePixels = Math.max(
          NODE_MIN_PIXELS,
          Math.min(NODE_MAX_PIXELS, (graph.radius[i] ?? 4) / worldPerPixel),
        );`, '        const basePixels = 6;');
  replace('        this.dummy.scale.setScalar(pixels * worldPerPixel);', `        this.dummy.quaternion.copy(camera.quaternion);
        this.dummy.scale.setScalar(pixels * worldPerPixel);
        const range = Math.max(40, bounds.radius * 2.8);
        const observerDistance = Math.hypot(px - basis.position[0], py - basis.position[1], pz - basis.position[2]);
        const distanceCue = Math.max(0, Math.min(1, (observerDistance / range - 0.25) / 1.5));
        this.distanceAttribute?.setX(i, distanceCue);`);
  replace('      if (this.radiusAttribute) this.radiusAttribute.needsUpdate = true;', '      if (this.radiusAttribute) this.radiusAttribute.needsUpdate = true;\n      if (this.distanceAttribute) this.distanceAttribute.needsUpdate = true;');

  // The background pass shares the CSS-pixel line renderer with the active
  // pass. It has one colour and omits active edges, so no RGBA upload per frame.
  replace('private readonly edgeMaterial: ShaderMaterial;', 'private readonly edgeMaterial: LineMaterial;');
  replace('private edges: LineSegments | null = null;', 'private edges: LineSegments2 | null = null;\n  private edgesDirty = true;');
  replaceRange('    this.edgeMaterial = new ShaderMaterial(', '    this.activeMaterial =', `
    this.edgeMaterial = new LineMaterial({
      color: toColor(palette.edgeRgb), linewidth: 1.16, worldUnits: false,
      transparent: true, depthWrite: false, opacity: palette.isDark ? 0.46 : 0.49,
    });
`);
  replace('      opacity: ACTIVE_LINE_ALPHA,', '      opacity: ACTIVE_LINE_ALPHA, depthWrite: false,');
  replace('    this.activeMaterial.resolution.set', '    this.edgeMaterial.resolution.set(viewport.width, viewport.height);\n    this.activeMaterial.resolution.set');
  replace('    this.activeColorKey = "";\n    this.setEmphasis', `
    this.edgeMaterial.color.copy(toColor(palette.edgeRgb));
    this.edgeMaterial.opacity = palette.isDark ? 0.46 : 0.49;
    this.activeColorKey = "";
    this.setEmphasis`);
  replaceRange('      const edgePositions = new Float32Array(', '      edges.frustumCulled = false;', `
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(new Float32Array(Math.max(1, graph.edges.length) * 6));
      geometry.instanceCount = 0;
      const edges = new LineSegments2(geometry, this.edgeMaterial);
      `);
  replace('      this.activeEdges = active;', '      active.renderOrder = 1;\n      this.activeEdges = active;');
  replace('    this.selected = selected;', `
    if (this.selected !== selected || this.selectedEdge !== selectedEdge || this.hoveredEdge !== hoveredEdge) this.edgesDirty = true;
    this.selected = selected;`);
  replace('      this.updateEdges(basis, bounds);', '      if (this.edgesDirty || this.positionsDirty) this.updateEdges();');
  replaceRange('  /**\n   * 普通连线：端点', '  private updateArrows(', `
  private updateEdges(): void {
    if (!this.edges || !this.graph) return;
    this.edgesDirty = false;
    const geometry = this.edges.geometry;
    const attribute = geometry.getAttribute("instanceStart") as InterleavedBufferAttribute;
    const vertices = attribute.data.array;
    let offset = 0;
    this.graph.edges.forEach(({ from, to }, index) => {
      if (index === this.selectedEdge || index === this.hoveredEdge || from === this.selected || to === this.selected) return;
      for (let k = 0; k < 3; k++) {
        vertices[offset + k] = this.positions[from * 3 + k]!;
        vertices[offset + k + 3] = this.positions[to * 3 + k]!;
      }
      offset += 6;
    });
    geometry.instanceCount = offset / 6;
    attribute.data.needsUpdate = true;
  }

`);

  // One shared rounded chevron. Its tip and the trimmed stroke use the same
  // camera-space point, even when the two nodes have very different depths.
  replaceRange('    this.arrowGeometry = new ConeGeometry(', '    this.arrowMaterial =', `
    const chevron = new Shape();
    chevron.moveTo(-0.64, 0.45);
    chevron.quadraticCurveTo(0, 1.12, 0.64, 0.45);
    chevron.lineTo(3.6, -3.65);
    chevron.quadraticCurveTo(4.14, -4.42, 3.35, -4.9);
    chevron.quadraticCurveTo(2.7, -5.25, 2.21, -4.54);
    chevron.lineTo(0, -1.55);
    chevron.lineTo(-2.21, -4.54);
    chevron.quadraticCurveTo(-2.7, -5.25, -3.35, -4.9);
    chevron.quadraticCurveTo(-4.14, -4.42, -3.6, -3.65);
    chevron.closePath();
    this.arrowGeometry = new ShapeGeometry(chevron, 5);
`);
  replace('this.arrowMaterial = new MeshBasicMaterial({ color: toColor(palette.edgeActiveRgb) });',
    'this.arrowMaterial = new MeshBasicMaterial({ color: toColor(palette.edgeActiveRgb), side: DoubleSide, transparent: true, depthWrite: false });');
  replace('      arrow.frustumCulled = false;', '      arrow.renderOrder = 2;\n      arrow.frustumCulled = false;');
  replaceRange('  private updateArrows(', '\n  /** 选中环', `
  private updateArrows(focal: number, halfHeight: number, basis: CameraBasis): void {
    if (!this.activeEdges || !this.relatedEdges.length) return;
    const attribute = this.activeEdges.geometry.getAttribute("instanceStart") as InterleavedBufferAttribute;
    const vertices = attribute.data.array as Float32Array;
    const pose = { angle: 0, scale: 1 };
    const gap = (index: number) => index === this.selected ? 13.5 : 8.5;
    this.relatedEdges.forEach(([from, to], index) => {
      const arrow = this.arrowPool[index];
      if (!arrow) return;
      const offset = index * 6;
      arrow.visible = trimConnection(vertices, offset, this.pointAt(from), this.pointAt(to), basis,
        focal * halfHeight, NEAR_PLANE, gap(from), gap(to) + 1, pose);
      if (!arrow.visible) return;
      arrow.position.fromArray(vertices, offset + 3);
      arrow.quaternion.copy(this.camera.quaternion);
      arrow.rotateZ(pose.angle);
      arrow.scale.setScalar(pose.scale);
    });
    attribute.data.needsUpdate = true;
  }
`);
  return code;
}
