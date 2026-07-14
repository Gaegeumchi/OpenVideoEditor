import type { FrameSource, Renderer } from './Renderer';

const EXTERNAL_SHADER = /* wgsl */ `
struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

struct Uniforms {
  scale: vec2<f32>,
  pad: vec2<f32>,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

@vertex
fn vs(@builtin(vertex_index) idx: u32) -> VSOut {
  var p = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
    vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0)
  );
  var uv = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(1.0, 0.0)
  );
  var out: VSOut;
  out.pos = vec4<f32>(p[idx] * u.scale, 0.0, 1.0);
  out.uv = uv[idx];
  return out;
}
`;

const EXTERNAL_FRAG = /* wgsl */ `
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var tex: texture_external;
@fragment
fn fs(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  return textureSampleBaseClampToEdge(tex, samp, uv);
}
`;

const TEX2D_FRAG = /* wgsl */ `
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var tex: texture_2d<f32>;
@fragment
fn fs(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  return textureSample(tex, samp, uv);
}
`;

export class WebGPURenderer implements Renderer {
  readonly backend = 'webgpu' as const;
  private canvas!: HTMLCanvasElement;
  private device!: GPUDevice;
  private context!: GPUCanvasContext;
  private format!: GPUTextureFormat;
  private sampler!: GPUSampler;
  private uniformBuf!: GPUBuffer;

  private externalPipeline!: GPURenderPipeline;
  private tex2dPipeline!: GPURenderPipeline;
  private tex2dLayout!: GPUBindGroupLayout;
  private externalLayout!: GPUBindGroupLayout;

  // reusable texture for non-video sources
  private tex2d?: GPUTexture;
  private tex2dW = 0;
  private tex2dH = 0;

  async init(canvas: HTMLCanvasElement): Promise<void> {
    this.canvas = canvas;
    if (!navigator.gpu) throw new Error('WebGPU not available');
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('No WebGPU adapter');
    this.device = await adapter.requestDevice();
    const ctx = canvas.getContext('webgpu');
    if (!ctx) throw new Error('No WebGPU canvas context');
    this.context = ctx;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({
      device: this.device,
      format: this.format,
      alphaMode: 'opaque',
    });

    this.sampler = this.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.uniformBuf = this.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // External texture pipeline
    this.externalLayout = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, externalTexture: {} },
      ],
    });
    this.externalPipeline = this.makePipeline(this.externalLayout, EXTERNAL_FRAG);

    // 2D texture pipeline (images / canvas frames)
    this.tex2dLayout = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    this.tex2dPipeline = this.makePipeline(this.tex2dLayout, TEX2D_FRAG);
  }

  private makePipeline(layout: GPUBindGroupLayout, frag: string): GPURenderPipeline {
    const module = this.device.createShaderModule({ code: EXTERNAL_SHADER + '\n' + frag });
    return this.device.createRenderPipeline({
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
  }

  private computeScale(srcW: number, srcH: number): [number, number] {
    const dstW = this.canvas.width || 1;
    const dstH = this.canvas.height || 1;
    if (srcW <= 0 || srcH <= 0) return [1, 1];
    const srcAspect = srcW / srcH;
    const dstAspect = dstW / dstH;
    if (srcAspect > dstAspect) return [1, dstAspect / srcAspect];
    return [srcAspect / dstAspect, 1];
  }

  drawFrame(source: FrameSource | null, srcW: number, srcH: number): void {
    if (!this.device) return;
    const [sx, sy] = this.computeScale(srcW, srcH);
    this.device.queue.writeBuffer(this.uniformBuf, 0, new Float32Array([sx, sy, 0, 0]));

    const encoder = this.device.createCommandEncoder();
    let view: GPUTextureView;
    try {
      view = this.context.getCurrentTexture().createView();
    } catch {
      return;
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });

    if (source) {
      if (source instanceof HTMLVideoElement && source.readyState >= 2) {
        const ext = this.device.importExternalTexture({ source });
        const bind = this.device.createBindGroup({
          layout: this.externalLayout,
          entries: [
            { binding: 0, resource: { buffer: this.uniformBuf } },
            { binding: 1, resource: this.sampler },
            { binding: 2, resource: ext },
          ],
        });
        pass.setPipeline(this.externalPipeline);
        pass.setBindGroup(0, bind);
        pass.draw(6);
      } else if (!(source instanceof HTMLVideoElement)) {
        this.uploadTex2d(source, srcW, srcH);
        if (this.tex2d) {
          const bind = this.device.createBindGroup({
            layout: this.tex2dLayout,
            entries: [
              { binding: 0, resource: { buffer: this.uniformBuf } },
              { binding: 1, resource: this.sampler },
              { binding: 2, resource: this.tex2d.createView() },
            ],
          });
          pass.setPipeline(this.tex2dPipeline);
          pass.setBindGroup(0, bind);
          pass.draw(6);
        }
      }
    }

    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  private uploadTex2d(source: FrameSource, srcW: number, srcH: number) {
    const w = Math.max(1, srcW);
    const h = Math.max(1, srcH);
    if (!this.tex2d || this.tex2dW !== w || this.tex2dH !== h) {
      this.tex2d?.destroy();
      this.tex2d = this.device.createTexture({
        size: [w, h],
        format: 'rgba8unorm',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.tex2dW = w;
      this.tex2dH = h;
    }
    try {
      this.device.queue.copyExternalImageToTexture(
        { source: source as GPUCopyExternalImageSource },
        { texture: this.tex2d },
        [w, h],
      );
    } catch {
      /* ignore upload failures */
    }
  }

  resize(width: number, height: number): void {
    if (!this.canvas) return;
    this.canvas.width = Math.max(1, Math.floor(width));
    this.canvas.height = Math.max(1, Math.floor(height));
  }

  dispose(): void {
    this.tex2d?.destroy();
    this.device?.destroy?.();
  }
}
