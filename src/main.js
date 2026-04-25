import "./styles.css";

const canvas = document.querySelector("#viewport");
const statusEl = document.querySelector("#status");
const sceneNameEl = document.querySelector("#sceneName");
const sceneStatsEl = document.querySelector("#sceneStats");
const splatScaleEl = document.querySelector("#splatScale");
const exposureEl = document.querySelector("#exposure");
const autoRotateEl = document.querySelector("#autoRotate");
const resetCameraEl = document.querySelector("#resetCamera");
const imageInput = document.querySelector("#imageInput");
const imagePreview = document.querySelector("#imagePreview");
const plyInput = document.querySelector("#plyInput");
const copyCommand = document.querySelector("#copyCommand");
const generateSplat = document.querySelector("#generateSplat");
const sharpCommand = document.querySelector("#sharpCommand");
const hostingNotice = document.querySelector("#hostingNotice");

const VERTEX_SIZE = 8;
const MAX_DEMO_SPLATS = 4200;

let renderer;
let scene = createDemoSplats(MAX_DEMO_SPLATS);
let camera = createCamera();
let pointer = null;
let lastTime = performance.now();
let selectedImage = null;
let generationAvailable = false;

init().catch((error) => {
  console.error(error);
  statusEl.textContent = error.message;
});

async function init() {
  renderer = await createRenderer(canvas);
  setScene(scene, "Demo gaussian cloud");
  await detectGenerationSupport();
  bindUi();
  requestAnimationFrame(frame);
}

function bindUi() {
  resetCameraEl.addEventListener("click", () => {
    camera = createCamera();
  });

  copyCommand.addEventListener("click", async () => {
    await navigator.clipboard.writeText(sharpCommand.textContent);
    statusEl.textContent = "Copied SHARP command.";
  });

  generateSplat.addEventListener("click", async () => {
    if (!selectedImage) return;
    await generateFromImage(selectedImage);
  });

  imageInput.addEventListener("change", () => {
    const file = imageInput.files?.[0];
    if (!file) return;
    selectedImage = file;
    imagePreview.src = URL.createObjectURL(file);
    imagePreview.classList.add("visible");
    generateSplat.disabled = !generationAvailable;
    statusEl.textContent = generationAvailable
      ? `Ready to generate locally: ${file.name}`
      : `Previewing ${file.name}. Drop a generated .ply to view it here.`;
  });

  plyInput.addEventListener("change", () => {
    const file = plyInput.files?.[0];
    if (file) loadPlyFile(file);
  });

  setupDropZone(document.querySelector("#imageDrop"), (file) => {
    if (!file?.type.startsWith("image/")) return;
    imageInput.files = makeFileList(file);
    imageInput.dispatchEvent(new Event("change"));
  });

  setupDropZone(document.querySelector("#plyDrop"), (file) => {
    if (file?.name.toLowerCase().endsWith(".ply")) loadPlyFile(file);
  });

  canvas.addEventListener("pointerdown", (event) => {
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, button: event.button };
    canvas.setPointerCapture(event.pointerId);
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!pointer) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    pointer.x = event.clientX;
    pointer.y = event.clientY;

    if (event.buttons & 2 || event.shiftKey) {
      camera.target[0] -= dx * 0.004 * camera.distance;
      camera.target[1] += dy * 0.004 * camera.distance;
    } else {
      camera.yaw += dx * 0.006;
      camera.pitch = clamp(camera.pitch + dy * 0.004, -1.35, 1.35);
    }
  });

  canvas.addEventListener("pointerup", () => {
    pointer = null;
  });

  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    camera.distance = clamp(camera.distance * Math.exp(event.deltaY * 0.001), 0.35, 24);
  }, { passive: false });
}

async function detectGenerationSupport() {
  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    generationAvailable = response.ok;
  } catch {
    generationAvailable = false;
  }

  document.body.classList.toggle("static-host", !generationAvailable);
  generateSplat.disabled = true;
  if (hostingNotice) hostingNotice.hidden = generationAvailable;
}

function setupDropZone(zone, onFile) {
  zone.addEventListener("dragover", (event) => {
    event.preventDefault();
    zone.classList.add("dragging");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("dragging"));
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    zone.classList.remove("dragging");
    onFile(event.dataTransfer.files?.[0]);
  });
}

function makeFileList(file) {
  const transfer = new DataTransfer();
  transfer.items.add(file);
  return transfer.files;
}

async function loadPlyFile(file) {
  statusEl.textContent = `Parsing ${file.name}...`;
  const buffer = await file.arrayBuffer();
  const parsed = parsePly(buffer);
  setScene(parsed, file.name);
}

async function generateFromImage(file) {
  if (!generationAvailable) {
    statusEl.textContent = "Generation is not available on static hosting. Generate a .ply locally with ml-sharp, then drop it into the viewer.";
    return;
  }

  generateSplat.disabled = true;
  generateSplat.textContent = "Running...";
  statusEl.textContent = "Running SHARP. The first run may download the model checkpoint.";

  try {
    const form = new FormData();
    form.append("image", file);
    const response = await fetch("/api/generate", {
      method: "POST",
      body: form
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error([result.error, trimLog(result.log)].filter(Boolean).join("\n\n"));
    }

    statusEl.textContent = `Loading ${result.name}...`;
    const plyResponse = await fetch(result.plyUrl);
    if (!plyResponse.ok) throw new Error(`Could not load generated PLY: ${plyResponse.status}`);
    const parsed = parsePly(await plyResponse.arrayBuffer());
    setScene(parsed, result.name);
  } catch (error) {
    console.error(error);
    statusEl.textContent = error.message;
  } finally {
    generateSplat.disabled = false;
    generateSplat.textContent = "Generate";
  }
}

function trimLog(log) {
  if (!log) return "";
  const lines = log.trim().split(/\r?\n/);
  return lines.slice(-8).join("\n");
}

function setScene(nextScene, name) {
  scene = nextScene;
  renderer.upload(scene.data);
  sceneNameEl.textContent = name;
  sceneStatsEl.textContent = `${scene.count.toLocaleString()} splats`;
  statusEl.textContent = `Loaded ${scene.count.toLocaleString()} gaussians.`;
}

function frame(now) {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;
  if (autoRotateEl.checked && !pointer) camera.yaw += dt * 0.35;
  renderer.draw({
    count: scene.count,
    camera,
    splatScale: Number(splatScaleEl.value),
    exposure: Number(exposureEl.value)
  });
  requestAnimationFrame(frame);
}

async function createRenderer(targetCanvas) {
  if (!navigator.gpu) {
    throw new Error("WebGPU is not available in this browser. Use current Chrome or Edge with HTTPS/localhost.");
  }

  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error("No WebGPU adapter was found.");

  const device = await adapter.requestDevice();
  const context = targetCanvas.getContext("webgpu");
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: "opaque" });

  const shader = device.createShaderModule({ code: wgsl });
  const pipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: {
      module: shader,
      entryPoint: "vs",
      buffers: []
    },
    fragment: {
      module: shader,
      entryPoint: "fs",
      targets: [{
        format,
        blend: {
          color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
          alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" }
        }
      }]
    },
    primitive: { topology: "triangle-list", cullMode: "none" },
    depthStencil: {
      format: "depth24plus",
      depthWriteEnabled: false,
      depthCompare: "less"
    }
  });

  const uniformBuffer = device.createBuffer({
    size: 256,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
  });
  const bindGroupLayout = pipeline.getBindGroupLayout(0);
  let splatBuffer = device.createBuffer({
    size: 32,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  });
  let bindGroup = makeBindGroup();
  let depthTexture;
  let width = 1;
  let height = 1;

  function makeBindGroup() {
    return device.createBindGroup({
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: { buffer: splatBuffer } }
      ]
    });
  }

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const nextWidth = Math.max(1, Math.floor(targetCanvas.clientWidth * dpr));
    const nextHeight = Math.max(1, Math.floor(targetCanvas.clientHeight * dpr));
    if (nextWidth === width && nextHeight === height) return;
    width = targetCanvas.width = nextWidth;
    height = targetCanvas.height = nextHeight;
    depthTexture = device.createTexture({
      size: [width, height],
      format: "depth24plus",
      usage: GPUTextureUsage.RENDER_ATTACHMENT
    });
  }

  return {
    upload(data) {
      splatBuffer.destroy();
      splatBuffer = device.createBuffer({
        size: Math.max(32, data.byteLength),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
      device.queue.writeBuffer(splatBuffer, 0, data);
      bindGroup = makeBindGroup();
    },
    draw({ count, camera, splatScale, exposure }) {
      resize();
      const aspect = width / height;
      const viewProjection = makeViewProjection(camera, aspect);
      const uniformData = new Float32Array(32);
      uniformData.set(viewProjection, 0);
      uniformData[16] = splatScale;
      uniformData[17] = exposure;
      uniformData[18] = width;
      uniformData[19] = height;
      device.queue.writeBuffer(uniformBuffer, 0, uniformData);

      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: context.getCurrentTexture().createView(),
          clearValue: { r: 0.035, g: 0.037, b: 0.045, a: 1 },
          loadOp: "clear",
          storeOp: "store"
        }],
        depthStencilAttachment: {
          view: depthTexture.createView(),
          depthClearValue: 1,
          depthLoadOp: "clear",
          depthStoreOp: "discard"
        }
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(6, count);
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
  };
}

const wgsl = /* wgsl */`
struct Uniforms {
  viewProjection: mat4x4<f32>,
  splatScale: f32,
  exposure: f32,
  viewportWidth: f32,
  viewportHeight: f32,
};

struct Splat {
  position: vec4<f32>,
  color: vec4<f32>,
};

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> splats: array<Splat>;

const corners = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0),
  vec2<f32>( 1.0, -1.0),
  vec2<f32>(-1.0,  1.0),
  vec2<f32>(-1.0,  1.0),
  vec2<f32>( 1.0, -1.0),
  vec2<f32>( 1.0,  1.0)
);

@vertex
fn vs(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instanceIndex: u32) -> VertexOut {
  let splat = splats[instanceIndex];
  let corner = corners[vertexIndex];
  var clip = uniforms.viewProjection * vec4<f32>(splat.position.xyz, 1.0);
  let pixelRadius = max(1.25, splat.position.w * uniforms.splatScale);
  let ndcOffset = vec2<f32>(
    corner.x * pixelRadius * 2.0 / uniforms.viewportWidth,
    corner.y * pixelRadius * 2.0 / uniforms.viewportHeight
  ) * clip.w;
  clip.x += ndcOffset.x;
  clip.y += ndcOffset.y;

  var out: VertexOut;
  out.position = clip;
  out.uv = corner;
  out.color = splat.color;
  return out;
}

@fragment
fn fs(in: VertexOut) -> @location(0) vec4<f32> {
  let falloff = exp(-dot(in.uv, in.uv) * 2.8);
  let alpha = clamp(in.color.a * falloff, 0.0, 1.0);
  let color = vec3<f32>(1.0) - exp(-in.color.rgb * uniforms.exposure);
  return vec4<f32>(color, alpha);
}
`;

function parsePly(buffer) {
  const bytes = new Uint8Array(buffer);
  const marker = "\nend_header\n";
  const headerEnd = findAscii(bytes, marker);
  if (headerEnd < 0) throw new Error("PLY header is missing end_header.");

  const decoder = new TextDecoder();
  const headerText = decoder.decode(bytes.slice(0, headerEnd + marker.length));
  const header = readPlyHeader(headerText);
  const bodyOffset = headerEnd + marker.length;
  if (!header.vertexCount) throw new Error("PLY does not contain vertex elements.");

  const data = header.format === "ascii"
    ? parseAsciiPly(decoder.decode(bytes.slice(bodyOffset)), header)
    : parseBinaryPly(buffer, bodyOffset, header);

  return { count: data.length / VERTEX_SIZE, data };
}

function readPlyHeader(text) {
  const lines = text.split(/\r?\n/);
  const header = { format: "ascii", vertexCount: 0, properties: [] };
  let inVertex = false;
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === "format") header.format = parts[1].replace("_little_endian", "");
    if (parts[0] === "element") {
      inVertex = parts[1] === "vertex";
      if (inVertex) header.vertexCount = Number(parts[2]);
    } else if (inVertex && parts[0] === "property") {
      header.properties.push({ type: parts[1], name: parts[2] });
    }
  }
  if (header.format === "binary_big_endian") throw new Error("Binary big-endian PLY is not supported yet.");
  return header;
}

function parseAsciiPly(text, header) {
  const rows = text.trim().split(/\r?\n/);
  const out = new Float32Array(header.vertexCount * VERTEX_SIZE);
  for (let i = 0; i < header.vertexCount; i++) {
    const values = rows[i].trim().split(/\s+/).map(Number);
    writeSplat(out, i, propertyMap(header.properties, values));
  }
  normalizeScene(out);
  return out;
}

function parseBinaryPly(buffer, offset, header) {
  const out = new Float32Array(header.vertexCount * VERTEX_SIZE);
  const view = new DataView(buffer);
  let cursor = offset;
  for (let i = 0; i < header.vertexCount; i++) {
    const values = {};
    for (const prop of header.properties) {
      const read = binaryReaders[prop.type];
      if (!read) throw new Error(`Unsupported PLY property type: ${prop.type}`);
      values[prop.name] = read(view, cursor);
      cursor += typeSizes[prop.type];
    }
    writeSplat(out, i, values);
  }
  normalizeScene(out);
  return out;
}

function propertyMap(properties, values) {
  const result = {};
  for (let i = 0; i < properties.length; i++) result[properties[i].name] = values[i];
  return result;
}

function writeSplat(out, index, values) {
  const base = index * VERTEX_SIZE;
  out[base] = Number(values.x ?? 0);
  out[base + 1] = Number(values.y ?? 0);
  out[base + 2] = Number(values.z ?? 0);
  out[base + 3] = gaussianRadius(values);

  const color = readColor(values);
  out[base + 4] = color[0];
  out[base + 5] = color[1];
  out[base + 6] = color[2];
  out[base + 7] = readOpacity(values);
}

function readColor(values) {
  if ("red" in values || "r" in values) {
    return [
      Number(values.red ?? values.r ?? 255) / 255,
      Number(values.green ?? values.g ?? 255) / 255,
      Number(values.blue ?? values.b ?? 255) / 255
    ];
  }

  const sh0 = 0.28209479177387814;
  return [
    clamp(0.5 + sh0 * Number(values.f_dc_0 ?? 0.8), 0, 1),
    clamp(0.5 + sh0 * Number(values.f_dc_1 ?? 0.8), 0, 1),
    clamp(0.5 + sh0 * Number(values.f_dc_2 ?? 0.8), 0, 1)
  ];
}

function readOpacity(values) {
  if ("alpha" in values) return clamp(Number(values.alpha) / 255, 0, 1);
  if ("opacity" in values) return sigmoid(Number(values.opacity));
  return 0.72;
}

function gaussianRadius(values) {
  const sx = Number(values.scale_0 ?? values.scale_x ?? -3.2);
  const sy = Number(values.scale_1 ?? values.scale_y ?? sx);
  const sz = Number(values.scale_2 ?? values.scale_z ?? sx);
  const scale = Math.exp(Math.max(sx, sy, sz));
  return clamp(scale * 220, 1.5, 48);
}

function normalizeScene(data) {
  const count = data.length / VERTEX_SIZE;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const base = i * VERTEX_SIZE;
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], data[base + axis]);
      max[axis] = Math.max(max[axis], data[base + axis]);
    }
  }
  const center = [
    (min[0] + max[0]) * 0.5,
    (min[1] + max[1]) * 0.5,
    (min[2] + max[2]) * 0.5
  ];
  const extent = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 0.001);
  const inv = 2.2 / extent;
  for (let i = 0; i < count; i++) {
    const base = i * VERTEX_SIZE;
    data[base] = (data[base] - center[0]) * inv;
    data[base + 1] = -(data[base + 1] - center[1]) * inv;
    data[base + 2] = (data[base + 2] - center[2]) * inv;
  }
}

function createDemoSplats(count) {
  const data = new Float32Array(count * VERTEX_SIZE);
  for (let i = 0; i < count; i++) {
    const base = i * VERTEX_SIZE;
    const t = i / count;
    const a = t * Math.PI * 13;
    const r = 0.15 + 0.95 * Math.sqrt(t);
    const noise = pseudoRandom(i) * 0.28;
    data[base] = Math.cos(a) * r + Math.sin(i * 7.1) * 0.06;
    data[base + 1] = Math.sin(t * Math.PI * 2) * 0.45 + noise;
    data[base + 2] = Math.sin(a) * r + Math.cos(i * 3.7) * 0.06;
    data[base + 3] = 4 + pseudoRandom(i + 99) * 14;
    data[base + 4] = 0.95 - t * 0.4;
    data[base + 5] = 0.42 + t * 0.48;
    data[base + 6] = 0.28 + pseudoRandom(i + 7) * 0.45;
    data[base + 7] = 0.18 + pseudoRandom(i + 31) * 0.42;
  }
  return { count, data };
}

function pseudoRandom(seed) {
  return fract(Math.sin(seed * 12.9898) * 43758.5453);
}

function createCamera() {
  return {
    yaw: -0.55,
    pitch: -0.18,
    distance: 4.2,
    target: [0, 0, 0]
  };
}

function makeViewProjection(cam, aspect) {
  const eye = [
    cam.target[0] + Math.sin(cam.yaw) * Math.cos(cam.pitch) * cam.distance,
    cam.target[1] + Math.sin(cam.pitch) * cam.distance,
    cam.target[2] + Math.cos(cam.yaw) * Math.cos(cam.pitch) * cam.distance
  ];
  return multiplyMat4(perspective(Math.PI / 4, aspect, 0.03, 100), lookAt(eye, cam.target, [0, 1, 0]));
}

function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0
  ]);
}

function lookAt(eye, center, up) {
  const z = normalize([eye[0] - center[0], eye[1] - center[1], eye[2] - center[2]]);
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
  ]);
}

function multiplyMat4(a, b) {
  const out = new Float32Array(16);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

function normalize(v) {
  const len = Math.hypot(...v) || 1;
  return v.map((value) => value / len);
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function sigmoid(value) {
  return 1 / (1 + Math.exp(-value));
}

function fract(value) {
  return value - Math.floor(value);
}

function findAscii(bytes, text) {
  const needle = new TextEncoder().encode(text);
  outer:
  for (let i = 0; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

const typeSizes = {
  char: 1,
  int8: 1,
  uchar: 1,
  uint8: 1,
  short: 2,
  int16: 2,
  ushort: 2,
  uint16: 2,
  int: 4,
  int32: 4,
  uint: 4,
  uint32: 4,
  float: 4,
  float32: 4,
  double: 8,
  float64: 8
};

const binaryReaders = {
  char: (view, offset) => view.getInt8(offset),
  int8: (view, offset) => view.getInt8(offset),
  uchar: (view, offset) => view.getUint8(offset),
  uint8: (view, offset) => view.getUint8(offset),
  short: (view, offset) => view.getInt16(offset, true),
  int16: (view, offset) => view.getInt16(offset, true),
  ushort: (view, offset) => view.getUint16(offset, true),
  uint16: (view, offset) => view.getUint16(offset, true),
  int: (view, offset) => view.getInt32(offset, true),
  int32: (view, offset) => view.getInt32(offset, true),
  uint: (view, offset) => view.getUint32(offset, true),
  uint32: (view, offset) => view.getUint32(offset, true),
  float: (view, offset) => view.getFloat32(offset, true),
  float32: (view, offset) => view.getFloat32(offset, true),
  double: (view, offset) => view.getFloat64(offset, true),
  float64: (view, offset) => view.getFloat64(offset, true)
};
