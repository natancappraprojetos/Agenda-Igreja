import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const dynamic = 'force-dynamic';

async function handleKeepAlive(request: Request) {
  try {
    const authHeader = request.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;
    
    // Se CRON_SECRET estiver configurado na Vercel, valida o token
    if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
    
    const supabase = createClient(supabaseUrl, supabaseKey);

    const nowIso = new Date().toISOString();

    // 1. Gravação real no banco (Gera transação no PostgreSQL e impede o Supabase de pausar por inatividade)
    const { error: upsertError } = await supabase
      .from('system_settings')
      .upsert({
        key: 'keep_alive_last_ping',
        value: nowIso,
        description: 'Timestamp do último keep-alive automático para evitar pausa do Supabase por inatividade',
        updated_at: nowIso
      });

    // 2. Consulta leve de leitura para garantir que as tabelas principais estão acessíveis
    const [locationsRes, eventsRes] = await Promise.allSettled([
      supabase.from('locations').select('id').limit(1),
      supabase.from('events').select('id').limit(1)
    ]);

    const dbWriteOk = !upsertError;
    const locationsOk = locationsRes.status === 'fulfilled' && !locationsRes.value.error;
    const eventsOk = eventsRes.status === 'fulfilled' && !eventsRes.value.error;

    return NextResponse.json({
      success: true,
      timestamp: nowIso,
      message: 'Keep-alive executado com sucesso no Supabase.',
      results: {
        database_write: dbWriteOk,
        locations_read: locationsOk,
        events_read: eventsOk
      }
    });
  } catch (err: any) {
    console.error('Exceção no ping do Supabase:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}

export async function GET(request: Request) {
  return handleKeepAlive(request);
}

export async function POST(request: Request) {
  return handleKeepAlive(request);
}
