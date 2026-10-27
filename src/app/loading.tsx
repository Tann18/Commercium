import React from 'react';

export default function Loading() {
  return (
    <div className="min-h-screen bg-background flex flex-col items-center justify-center p-6 text-center">
      {/* Ambient Glow */}
      <div className="absolute h-80 w-80 rounded-full bg-brand-gradient opacity-10 blur-3xl pointer-events-none" />

      {/* Official MICFE Logo Card */}
      <div className="relative rounded-2xl bg-white p-5 shadow-2xl border border-border/60 max-w-sm sm:max-w-md w-full flex items-center justify-center animate-in fade-in-50 zoom-in-95 duration-500">
        <img
          src="/mice-logo-transparent.png"
          alt="Manipal Institute of Commerce Finance & Economics"
          className="w-full h-auto object-contain max-h-18"
        />
      </div>

      {/* Animated Loading Bar */}
      <div className="relative mt-8 flex flex-col items-center gap-3">
        <div className="h-1.5 w-48 overflow-hidden rounded-full bg-muted">
          <div className="h-full w-full bg-brand-gradient animate-pulse rounded-full" />
        </div>
        <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground font-medium">
          Loading Commercium 3.0…
        </p>
      </div>
    </div>
  );
}
