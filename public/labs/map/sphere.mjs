// Analytic orthographic sphere: source cartography and solar geometry only.
const VERTEX = `attribute vec2 position;void main(){gl_Position=vec4(position,0.0,1.0);}`;
const FRAGMENT = `precision highp float;
uniform vec2 resolution;uniform vec2 center;uniform float radius;uniform vec2 rotation;
uniform vec3 sunlight;uniform bool daylight;uniform sampler2D cartography;
const float PI=3.141592653589793;
void main(){
 vec2 p=(gl_FragCoord.xy-center)/radius;float r2=dot(p,p);vec3 background=vec3(.043137,.117647,.176471);
 if(r2>=1.0){gl_FragColor=vec4(background,1.0);return;}
 float z=sqrt(1.0-r2);float lat=asin(clamp(sin(rotation.y)*z+cos(rotation.y)*p.y,-1.0,1.0));
 float lon=rotation.x+atan(p.x,cos(rotation.y)*z-sin(rotation.y)*p.y);
 vec2 uv=vec2(fract((lon+PI)/(2.0*PI)),.5-lat/PI);vec3 color=texture2D(cartography,uv).rgb;
 float altitude=dot(vec3(p,z),sunlight);float night=daylight?(1.0-smoothstep(-.20,.10,altitude))*.44:0.0;
 color=mix(color,vec3(.01176,.07843,.14902),night);
 float limb=1.0-smoothstep(0.0,.65,z);color=mix(color,vec3(.01,.075,.14),limb*.38);
 color+=vec3(.04,.12,.14)*pow(1.0-z,5.0)*max(0.0,altitude+.25);
 float edge=1.0-smoothstep(1.0-1.5/radius,1.0,sqrt(r2));
 gl_FragColor=vec4(mix(background,color,edge),1.0);
}`;
export class SphereRenderer {
  constructor(canvas, onChange) {
    this.canvas = canvas;
    this.onChange = onChange;
    this.gl = null;
    this.ready = false;
    this.failed = false;
    this.key = null;
    this.lost = false;
    try {
      this.gl = canvas.getContext("webgl", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: "low-power",
      });
      if (this.gl) this.initialize();
    } catch {
      this.failed = true;
    }
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.lost = true;
      this.ready = false;
      this.key = null;
      onChange();
    });
    canvas.addEventListener("webglcontextrestored", () => {
      this.lost = false;
      this.ready = false;
      this.key = null;
      try {
        this.initialize();
      } catch {
        this.failed = true;
      }
      onChange();
    });
  }
  get available() {
    return !!this.gl && !this.failed && !this.lost && !this.gl.isContextLost();
  }
  initialize() {
    const gl = this.gl;
    function shader(type, source) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
        throw Error("Sphere shader compilation failed.");
      return s;
    }
    const program = gl.createProgram(),
      vertex = shader(gl.VERTEX_SHADER, VERTEX),
      fragment = shader(gl.FRAGMENT_SHADER, FRAGMENT);
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error("Sphere shader linkage failed.");
    this.program = program;
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const position = gl.getAttribLocation(program, "position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    this.uniforms = Object.fromEntries(
      [
        "resolution",
        "center",
        "radius",
        "rotation",
        "sunlight",
        "daylight",
        "cartography",
      ].map((k) => [k, gl.getUniformLocation(program, k)]),
    );
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(this.uniforms.cartography, 0);
    this.failed = false;
  }
  setCartography(features, selected, borders, d3) {
    if (!this.available) return false;
    const key = (selected ?? "none") + ":" + borders + ":" + features.length;
    if (key === this.key && this.ready) return true;
    const gl = this.gl,
      max = gl.getParameter(gl.MAX_TEXTURE_SIZE),
      width =
        max >= 4096 && (!navigator.deviceMemory || navigator.deviceMemory > 4)
          ? 4096
          : Math.min(2048, 2 ** Math.floor(Math.log2(max)));
    if (width < 1024) return false;
    const surface = document.createElement("canvas");
    surface.width = width;
    surface.height = width / 2;
    const ctx = surface.getContext("2d", { alpha: false });
    if (!ctx) return false;
    ctx.fillStyle = "#326d83";
    ctx.fillRect(0, 0, width, width / 2);
    const projection = d3
        .geoEquirectangular()
        .scale(width / (Math.PI * 2))
        .translate([width / 2, width / 4])
        .precision(0.15),
      path = d3.geoPath(projection, ctx);
    for (const f of features) {
      ctx.beginPath();
      path(f);
      ctx.fillStyle = f.id === selected ? "#edcf91" : "#bcd9d3";
      ctx.fill();
      if (borders) {
        ctx.lineWidth = 0.65;
        ctx.strokeStyle = "#47767b9c";
        ctx.stroke();
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      surface,
    );
    this.ready = gl.getError() === gl.NO_ERROR;
    this.key = this.ready ? key : null;
    return this.ready;
  }
  draw({ width, height, ratio, cx, cy, radius, rotation, sun, daylight }) {
    if (!this.available || !this.ready) return false;
    const gl = this.gl,
      deg = Math.PI / 180,
      lat = rotation[1] * deg,
      a = sun.lat * deg,
      l = (sun.lon - rotation[0]) * deg;
    const pixelWidth = Math.round(width * ratio),
      pixelHeight = Math.round(height * ratio);
    if (
      this.canvas.width !== pixelWidth ||
      this.canvas.height !== pixelHeight
    ) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
    gl.viewport(0, 0, pixelWidth, pixelHeight);
    gl.useProgram(this.program);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform2f(this.uniforms.resolution, pixelWidth, pixelHeight);
    gl.uniform2f(this.uniforms.center, cx * ratio, (height - cy) * ratio);
    gl.uniform1f(this.uniforms.radius, radius * ratio);
    gl.uniform2f(this.uniforms.rotation, rotation[0] * deg, lat);
    gl.uniform3f(
      this.uniforms.sunlight,
      Math.cos(a) * Math.sin(l),
      Math.cos(lat) * Math.sin(a) - Math.sin(lat) * Math.cos(a) * Math.cos(l),
      Math.sin(lat) * Math.sin(a) + Math.cos(lat) * Math.cos(a) * Math.cos(l),
    );
    gl.uniform1i(this.uniforms.daylight, daylight ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return !gl.isContextLost();
  }
}
