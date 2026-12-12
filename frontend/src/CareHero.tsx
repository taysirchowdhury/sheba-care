import { useEffect, useRef } from 'react';

export function CareArtwork() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const rings = Array.from({ length: 48 }, (_, index) => {
      const offset = index / 47;
      const points = Array.from({ length: 145 }, (_, step) => {
        const angle = 2 * Math.PI * step / 144;
        const width = 1.04 + .45 * Math.cos(2 * angle);
        const plane = 1.05 * (offset - .5) + .35 * Math.sin(angle);
        const x = width * Math.cos(angle);
        const y = .7 * Math.sin(angle) + (offset - .5) * 1.55;
        const z = .66 * Math.sin(2 * angle + offset * 2.3);
        return [x * Math.cos(plane) - y * Math.sin(plane), x * Math.sin(plane) + y * Math.cos(plane), z];
      });
      return { offset, points };
    });

    function render(time: number) {
      if (!canvas || !context) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = Math.min(window.devicePixelRatio, 2);
      const pixelWidth = Math.round(width * ratio);
      const pixelHeight = Math.round(height * ratio);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      const scale = Math.min(width * .28, height * .23);
      const centerX = width * .53;
      const centerY = height * .53;
      const rise = .10 * Math.sin(time / 6500);
      const yaw = -.36 + .32 * Math.sin(time / 8500);
      rings.forEach(({ offset, points }) => {
        const opacity = .44 + .33 * Math.sin(offset * Math.PI);
        const color = context.createLinearGradient(centerX - scale * 1.45, centerY - scale, centerX + scale * 1.35, centerY + scale);
        color.addColorStop(0, 'rgba(136,175,147,0.10)');
        color.addColorStop(.33, `rgba(150,188,155,${opacity})`);
        color.addColorStop(.63, `rgba(213,230,187,${opacity})`);
        color.addColorStop(.80, `rgba(138,179,151,${opacity})`);
        color.addColorStop(1, 'rgba(164,195,164,0.22)');
        context.strokeStyle = color;
        context.lineWidth = offset < .04 || offset > .96 ? 1.35 : .92;
        context.beginPath();
        points.forEach(([x, y, z], index) => {
          const rx = x * Math.cos(yaw) + z * Math.sin(yaw);
          const rz = z * Math.cos(yaw) - x * Math.sin(yaw);
          const perspective = 3.5 / (3.5 + rz);
          const px = centerX + (rx - y * .21) * perspective * scale;
          const py = centerY + (y + rx * .22 + rz * .23 + rise) * perspective * scale;
          if (index === 0) context.moveTo(px, py);
          else context.lineTo(px, py);
        });
        context.stroke();
      });
    }

    let frame = 0;
    const animate = (time: number) => {
      render(time);
      frame = window.requestAnimationFrame(animate);
    };
    const syncMotion = () => {
      window.cancelAnimationFrame(frame);
      if (reducedMotion.matches) render(0);
      else frame = window.requestAnimationFrame(animate);
    };
    const resize = new ResizeObserver(() => { if (reducedMotion.matches) render(0); });
    resize.observe(canvas);
    reducedMotion.addEventListener('change', syncMotion);
    syncMotion();
    return () => {
      window.cancelAnimationFrame(frame);
      resize.disconnect();
      reducedMotion.removeEventListener('change', syncMotion);
    };
  }, []);

  return <div className="care-art" aria-hidden="true"><canvas ref={canvasRef} /></div>;
}

// Original healthcare-inspired vector art. The pulse is decorative, not patient data.
function HealthArtwork() {
  return <div className="health-art" aria-hidden="true">
    <svg viewBox="0 0 520 460" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="health-glow"><stop stopColor="#a5c7a0" stopOpacity=".19"/><stop offset="1" stopColor="#a5c7a0" stopOpacity="0"/></radialGradient>
        <linearGradient id="health-cross" x1="112" y1="86" x2="414" y2="378" gradientUnits="userSpaceOnUse"><stop stopColor="#e3edce" stopOpacity=".9"/><stop offset="1" stopColor="#75a888" stopOpacity=".34"/></linearGradient>
        <linearGradient id="health-fill" x1="125" y1="105" x2="390" y2="380" gradientUnits="userSpaceOnUse"><stop stopColor="#bdd3b0" stopOpacity=".16"/><stop offset="1" stopColor="#82ae91" stopOpacity=".025"/></linearGradient>
      </defs>
      <circle cx="260" cy="230" r="225" fill="url(#health-glow)"/>
      <g stroke="#b5d0b5" strokeWidth=".9" opacity=".28"><circle cx="260" cy="230" r="206"/><circle cx="260" cy="230" r="176"/><circle cx="260" cy="230" r="146"/><path d="M40 230h440M260 10v440" strokeDasharray="3 9" /></g>
      <g className="health-orbit" stroke="#b8d3ad" strokeWidth="1.5"><circle cx="260" cy="230" r="206" strokeDasharray="22 1273"/><circle cx="260" cy="24" r="4" fill="#d7e4be"/></g>
      <g className="health-symbol">
        <path d="M216 88h88a12 12 0 0 1 12 12v65h66a12 12 0 0 1 12 12v106a12 12 0 0 1-12 12h-66v65a12 12 0 0 1-12 12h-88a12 12 0 0 1-12-12v-65h-66a12 12 0 0 1-12-12V177a12 12 0 0 1 12-12h66v-65a12 12 0 0 1 12-12Z" fill="url(#health-fill)" stroke="url(#health-cross)" strokeWidth="2"/>
        <path d="M220 102h80a6 6 0 0 1 6 6v67h69a8 8 0 0 1 8 8v92a8 8 0 0 1-8 8h-69v69a6 6 0 0 1-6 6h-80a6 6 0 0 1-6-6v-69h-69a8 8 0 0 1-8-8v-92a8 8 0 0 1 8-8h69v-67a6 6 0 0 1 6-6Z" stroke="#d7e4be" strokeOpacity=".18"/>
        <path d="M80 230h102l17-24 23 49 37-90 31 107 17-42h132" stroke="#d7e4be" strokeOpacity=".16" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/>
        <path className="health-pulse" d="M80 230h102l17-24 23 49 37-90 31 107 17-42h132" stroke="#e8f0d7" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/>
      </g>
      <g opacity=".6" stroke="#b9d6b1" strokeWidth="1.2"><path d="M51 95h14m-7-7v14M455 367h14m-7-7v14M103 370h8m-4-4v8M429 86h8m-4-4v8"/></g>
    </svg>
  </div>;
}

export function CareHero() {
  return <section className="care-hero" aria-labelledby="care-title">
    <div className="care-copy">
      <p className="care-tagline">Connecting You to Care.</p>
      <h1 id="care-title">Healthcare,<br /><em>within reach.</em></h1>
      <p className="care-intro">A simpler way to connect with the care you need.</p>
      <div className="care-actions">
        <a className="care-primary" href="#care-services">Explore care <span className="care-arrow" aria-hidden="true" /></a>
      </div>
      <p className="care-hero-meta">Doctors <span aria-hidden="true">·</span> Pharmacies <span aria-hidden="true">·</span> Medicines</p>
    </div>
    <HealthArtwork />
  </section>;
}
