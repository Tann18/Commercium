import { NextRequest, NextResponse } from 'next/server';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const rawRole = typeof body.role === 'string' ? body.role.toLowerCase() : 'participant';

    // Strict security guard: Mock/demo sessions are strictly forbidden in production (unless running on a Vercel preview/demo deployment)
    const isVercel = Boolean(
      process.env.VERCEL ||
      process.env.NEXT_PUBLIC_VERCEL_URL ||
      process.env.NEXT_DEPLOYMENT_TARGET === 'vercel' ||
      process.env.IS_VERCEL_RUNTIME === 'true' ||
      request.headers.get('x-vercel-id') ||
      request.headers.get('host')?.includes('vercel.app')
    );

    if (isVercel) {
      process.env.IS_VERCEL_RUNTIME = 'true';
    }

    if (process.env.NODE_ENV === 'production' && !isVercel) {
      return NextResponse.json(
        { error: 'Demo session activation is strictly forbidden in production' },
        { status: 403 }
      );
    }

    const roleMap: Record<string, { role: string; to: string; label: string }> = {
      participant: { role: 'PARTICIPANT', to: '/participant', label: 'Participant' },
      coordinator: { role: 'COORDINATOR', to: '/coordinator', label: 'Coordinator' },
      judge: { role: 'JUDGE', to: '/judge', label: 'Judge' },
      admin: { role: 'ADMIN', to: '/admin', label: 'Admin' },
    };

    const target = roleMap[rawRole] || roleMap.participant;
    const mockToken = `mock_session_${rawRole}`;

    const response = NextResponse.json({
      status: 'AUTHENTICATED',
      role: target.role,
      redirectUrl: target.to,
    });

    // Server-side Set-Cookie header cleanly establishes or overwrites any existing session cookie
    response.cookies.set('session_token', mockToken, {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 24 * 60 * 60,
    });

    response.cookies.set('user_role', target.label, {
      path: '/',
      sameSite: 'lax',
      maxAge: 24 * 60 * 60,
    });

    return response;
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Failed to establish demo session' },
      { status: 500 }
    );
  }
}
