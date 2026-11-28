'use client';

import { useState, useEffect, useCallback } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/lib/hooks/useAuth';
import { useToast } from '@/lib/hooks/useToast';
import Link from 'next/link';
import type { ChurchEvent, CalendarView, AppRoleName } from '@/lib/types';
import PersonSelect from '@/components/ui/PersonSelect';
import {
  getMonthDays, getWeekDays, isToday, isSameDay,
  formatMonthYear, getWeekdayShort, getWeekdayName,
  formatDayMonth, toDateString, parseDate, formatDateShort,
} from '@/lib/utils/dates';
import { formatTime } from '@/lib/utils/liturgy-calculator';
import html2canvas from 'html2canvas';
import { canManageEvent } from '@/lib/utils/permissions';
import { deleteEventAction } from '@/app/actions';

export default function AgendaPage() {
  const [view, setView] = useState<CalendarView>('month');
  const [currentDate, setCurrentDate] = useState(new Date());
  const [events, setEvents] = useState<ChurchEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<ChurchEvent | null>(null);
  const [eventParticipants, setEventParticipants] = useState<any[]>([]);
  const [availableRoles, setAvailableRoles] = useState<any[]>([]);
  const [addingExtraRole, setAddingExtraRole] = useState(false);
  const [newExtraRoleId, setNewExtraRoleId] = useState('');
  
  const [agendaType, setAgendaType] = useState<'geral' | 'especifica'>('geral');
  const [printPeriod, setPrintPeriod] = useState<'mes' | 'trimestre'>('mes');
  const [selectedMinistry, setSelectedMinistry] = useState<string>('');
  
  const [locations, setLocations] = useState<any[]>([]);
  const [eventTypes, setEventTypes] = useState<any[]>([]);

  const supabase = createClient();
  const { user, isLeadership, roles } = useAuth();
  const { addToast } = useToast();
  
  const hasTeam = roles.some(r => (['musica', 'sonoplastia', 'diacono', 'anciao', 'admin', 'escola_sabatina'] as AppRoleName[]).includes(r));

  useEffect(() => {
    if (!selectedMinistry && roles.length > 0) {
      if (roles.includes('admin')) setSelectedMinistry('anciao');
      else {
        const available = (['anciao', 'musica', 'sonoplastia', 'diacono', 'escola_sabatina'] as AppRoleName[]).find(r => roles.includes(r));
        if (available) setSelectedMinistry(available);
      }
    }
  }, [roles, selectedMinistry]);

  useEffect(() => {
    // Keep-alive silencioso em segundo plano para manter o Supabase ativo
    try {
      const lastPing = localStorage.getItem('last_keepalive_ping');
      const now = Date.now();
      // Dispara no máximo uma vez a cada 24h por dispositivo para manter o banco ativo
      if (!lastPing || now - parseInt(lastPing, 10) > 24 * 60 * 60 * 1000) {
        localStorage.setItem('last_keepalive_ping', now.toString());
        fetch('/api/cron/keepalive').catch(() => {});
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (user) {
      const fetchLookups = async () => {
        const [locs, types] = await Promise.all([
          supabase.from('locations').select('*').eq('is_active', true).order('name'),
          supabase.from('event_types').select('*').eq('is_active', true).order('sort_order')
        ]);
        if (locs.data) setLocations(locs.data);
        if (types.data) setEventTypes(types.data);
      };
      fetchLookups();
    }
  }, [user, supabase]);

  const fetchExtraParticipants = useCallback(async (eventId: string) => {
    const { data: epData } = await supabase
      .from('event_participants')
      .select('*, role:roles(*), person:people(*)')
      .eq('event_id', eventId);
    if (epData) setEventParticipants(epData);
    
    const { data: rolesData } = await supabase.from('roles').select('*').order('name');
    if (rolesData) setAvailableRoles(rolesData);
  }, [supabase]);

  useEffect(() => {
    if (selectedEvent) {
      fetchExtraParticipants(selectedEvent.id);
    }
  }, [selectedEvent?.id, fetchExtraParticipants]);

  const handleUpdateEventField = async (eventId: string, field: string, value: any) => {
    try {
      const { error } = await supabase.from('events').update({ [field]: value }).eq('id', eventId);
      if (error) throw error;

      // Sincronizar com event_participants para manter as escalas em harmonia
      if (['worship_leader_id', 'sound_person_id', 'preacher_id'].includes(field)) {
        const roleMap: Record<string, string> = {
          worship_leader_id: 'Líder de Louvor',
          sound_person_id: 'Sonoplasta',
          preacher_id: 'Pregador'
        };
        const targetRoleName = roleMap[field];
        const roleObj = availableRoles.find(r => r.name.toLowerCase().includes(targetRoleName.toLowerCase()));
        if (roleObj) {
          if (!value) {
            await supabase.from('event_participants').delete().eq('event_id', eventId).eq('role_id', roleObj.id);
          } else {
            const { data: existing } = await supabase.from('event_participants').select('id').eq('event_id', eventId).eq('role_id', roleObj.id).maybeSingle();
            if (existing) {
              await supabase.from('event_participants').update({ person_id: value }).eq('id', existing.id);
            } else {
              await supabase.from('event_participants').insert({ event_id: eventId, role_id: roleObj.id, person_id: value });
            }
          }
        }
      }
      
      const { data } = await supabase
        .from('events')
        .select(`
          *,
          event_type:event_types(*),
          location:locations(*),
          preacher:people!events_preacher_id_fkey(*),
          worship_leader:people!events_worship_leader_id_fkey(*),
          sound_person:people!events_sound_person_id_fkey(*),
          responsible_person:people!events_responsible_person_id_fkey(*),
          participants:event_participants(role:roles(name), person:people(name, id))
        `)
        .eq('id', eventId)
        .single();
        
      if (data) {
        setSelectedEvent(data as ChurchEvent);
        setEvents(prev => prev.map(e => e.id === eventId ? (data as ChurchEvent) : e));
        fetchExtraParticipants(eventId);
        addToast({ type: 'success', title: 'Salvo com sucesso' });
      }
    } catch (err) {
      console.error(err);
      addToast({ type: 'error', title: 'Erro ao atualizar' });
    }
  };

  const handleDeleteEvent = async (eventId: string) => {
    if (!confirm('Deseja realmente excluir este evento da agenda? Todas as escalas vinculadas a ele serão removidas.')) return;
    try {
      setLoading(true);
      const res = await deleteEventAction(eventId);
      if (res.success) {
        addToast({ type: 'success', title: 'Evento excluído com sucesso!' });
        setSelectedEvent(null);
        setEvents(prev => prev.filter(e => e.id !== eventId));
      }
    } catch (err: any) {
      console.error(err);
      addToast({ type: 'error', title: 'Erro ao excluir evento', message: err.message });
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateExtraRole = async (epId: string | undefined, eventId: string, roleId: string, personId: string | null) => {
    try {
      if (!personId && epId) {
        // Delete
        await supabase.from('event_participants').delete().eq('id', epId);
      } else if (personId && !epId) {
        // Insert
        await supabase.from('event_participants').insert({ event_id: eventId, role_id: roleId, person_id: personId });
      } else if (personId && epId) {
        // Update
        await supabase.from('event_participants').update({ person_id: personId }).eq('id', epId);
      }
      
      await fetchExtraParticipants(eventId);
      addToast({ type: 'success', title: 'Função atualizada com sucesso' });
    } catch (err) {
      console.error(err);
      addToast({ type: 'error', title: 'Erro ao atualizar função' });
    }
  };

  const fetchEvents = useCallback(async () => {
    setLoading(true);
    try {
      let startDate: string;
      let endDate: string;

      if (agendaType === 'especifica' && printPeriod === 'trimestre') {
        const d = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1);
        startDate = toDateString(d);
        const endD = new Date(currentDate.getFullYear(), currentDate.getMonth() + 3, 0);
        endDate = toDateString(endD);
      } else if (view === 'month' || agendaType === 'especifica') {
        const days = getMonthDays(currentDate.getFullYear(), currentDate.getMonth());
        startDate = toDateString(days[0]);
        endDate = toDateString(days[days.length - 1]);
      } else if (view === 'week') {
        const days = getWeekDays(currentDate);
        startDate = toDateString(days[0]);
        endDate = toDateString(days[6]);
      } else {
        startDate = toDateString(currentDate);
        endDate = toDateString(currentDate);
      }

      const { data } = await supabase
        .from('events')
        .select(`
          *,
          event_type:event_types(*),
          location:locations(*),
          preacher:people!events_preacher_id_fkey(*),
          worship_leader:people!events_worship_leader_id_fkey(*),
          sound_person:people!events_sound_person_id_fkey(*),
          responsible_person:people!events_responsible_person_id_fkey(*),
          participants:event_participants(role:roles(name), person:people(name, id))
        `)
        .gte('date', startDate)
        .lte('date', endDate)
        .in('status', ['scheduled', 'confirmed', 'completed'])
        .order('date', { ascending: true })
        .order('start_time', { ascending: true });

      setEvents((data || []) as unknown as ChurchEvent[]);
    } catch (error) {
      console.error('Error fetching events:', error);
    } finally {
      setLoading(false);
    }
  }, [currentDate, view, agendaType, printPeriod, supabase]);

  useEffect(() => {
    fetchEvents();
  }, [fetchEvents]);

  const navigate = (direction: number) => {
    const d = new Date(currentDate);
    if (view === 'month') d.setMonth(d.getMonth() + direction);
    else if (view === 'week') d.setDate(d.getDate() + 7 * direction);
    else d.setDate(d.getDate() + direction);
    setCurrentDate(d);
  };

  const goToday = () => setCurrentDate(new Date());

  const getEventsForDate = (date: Date) =>
    events
      .filter(e => isSameDay(parseDate(e.date), date))
      .sort((a, b) => {
        // Comissão sempre no topo, independente do horário
        const aIsComissao = a.event_type?.name?.toLowerCase().includes('comissão');
        const bIsComissao = b.event_type?.name?.toLowerCase().includes('comissão');
        if (aIsComissao && !bIsComissao) return -1;
        if (bIsComissao && !aIsComissao) return 1;
        return (a.start_time || '').localeCompare(b.start_time || '');
      });

  const getDateLabel = () => {
    if (view === 'month') return formatMonthYear(currentDate);
    if (view === 'week') {
      const days = getWeekDays(currentDate);
      return `${formatDayMonth(days[0])} — ${formatDayMonth(days[6])}`;
    }
    return `${getWeekdayName(currentDate)}, ${formatDateShort(currentDate)}`;
  };

  const renderEventCard = (event: ChurchEvent) => {
    const borderColor = event.event_type?.color || 'var(--primary)';
    return (
      <div
        key={event.id}
        className="event-card"
        style={{ borderLeftColor: borderColor }}
        onClick={() => setSelectedEvent(event)}
      >
        <div className="event-card-time">
          {formatTime(event.start_time)}
        </div>
        <div className="event-card-content">
          <div className="event-card-title">
            {event.event_type?.icon} {event.title}
          </div>
          <div className="event-card-info">
            {event.preacher && (
              <span className="event-card-info-item">
                🎤 {event.preacher.name}
              </span>
            )}
            {event.location && (
              <span className="event-card-info-item">
                📍 {event.location.name}
              </span>
            )}
            {event.worship_leader && (
              <span className="event-card-info-item">
                🎵 {event.worship_leader.name}
              </span>
            )}
          </div>
          {isLeadership && (
            <div className="event-card-status">
              {(() => {
                const hasPreacherParticipant = event.participants?.some(p => p.role?.name?.toLowerCase().includes('pregador'));
                return (event.preacher || hasPreacherParticipant) ? (
                  <span className="badge badge-success">✅ Pregador</span>
                ) : event.event_type?.name === 'Culto' ? (
                  <span className="badge badge-danger">❌ Pregador</span>
                ) : null;
              })()}
              {(() => {
                const hasSoundParticipant = event.participants?.some(p => p.role?.name?.toLowerCase().includes('sonoplasta'));
                return event.needs_sound && !(event.sound_person || hasSoundParticipant) ? (
                  <span className="badge badge-warning">⚠️ Sonoplastia</span>
                ) : event.needs_sound && (event.sound_person || hasSoundParticipant) ? (
                  <span className="badge badge-success">✅ Sonoplastia</span>
                ) : null;
              })()}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderMonthView = () => {
    const days = getMonthDays(currentDate.getFullYear(), currentDate.getMonth());
    const weekdays = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

    return (
      <div className="calendar-grid">
        {weekdays.map(day => (
          <div key={day} className="calendar-weekday">{day}</div>
        ))}
        {days.map((day, i) => {
          const dayEvents = getEventsForDate(day);
          const isCurrentMonth = day.getMonth() === currentDate.getMonth();
          return (
            <div
              key={i}
              className={`calendar-day ${!isCurrentMonth ? 'other-month' : ''} ${isToday(day) ? 'today' : ''}`}
              onClick={() => {
                setCurrentDate(day);
                setView('day');
              }}
            >
              <div className="calendar-day-header" style={{ display: 'flex', justifyContent: 'flex-start', alignItems: 'center', gap: '4px', width: '100%' }}>
                <span className="calendar-day-number">{day.getDate()}</span>
                <Link
                  href={`/agendar?date=${toDateString(day)}`}
                  onClick={(e) => e.stopPropagation()}
                  style={{ color: 'var(--primary)', textDecoration: 'none', fontSize: '1.2rem', lineHeight: 1, fontWeight: 'bold' }}
                  title="Agendar Evento"
                >
                  +
                </Link>
              </div>
              <div className="calendar-day-events">
                {dayEvents.slice(0, 3).map(ev => (
                  <div
                    key={ev.id}
                    className="calendar-event-pill"
                    style={{
                      background: ev.event_type?.color || 'var(--primary)',
                      color: 'white',
                    }}
                    title={`${formatTime(ev.start_time)} ${ev.title}`}
                  >
                    <span className="hide-on-mobile">{formatTime(ev.start_time)} </span>{ev.title}
                  </div>
                ))}
                {dayEvents.length > 3 && (
                  <div className="calendar-event-pill" style={{ background: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}>
                    +{dayEvents.length - 3} mais
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderWeekView = () => {
    const days = getWeekDays(currentDate);

    return (
      <div className="calendar-list">
        {days.map(day => {
          const dayEvents = getEventsForDate(day);
          return (
            <div key={day.toISOString()} className={`calendar-list-day ${isToday(day) ? 'today' : ''}`}>
              <div className="calendar-list-day-header">
                <span className="calendar-list-day-name">{getWeekdayShort(day)}</span>
                <span className="calendar-list-day-date">{day.getDate()}</span>
              </div>
              <div className="calendar-list-events">
                {dayEvents.length === 0 ? (
                  <div className="calendar-list-empty">Nenhum evento</div>
                ) : (
                  dayEvents.map(renderEventCard)
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderDayView = () => {
    const dayEvents = getEventsForDate(currentDate);

    return (
      <div className="calendar-list">
        <div className={`calendar-list-day ${isToday(currentDate) ? 'today' : ''}`}>
          <div className="calendar-list-day-header">
            <span className="calendar-list-day-name">{getWeekdayName(currentDate)}</span>
            <span className="calendar-list-day-date">
              {currentDate.getDate()} de {formatMonthYear(currentDate)}
            </span>
          </div>
          <div className="calendar-list-events">
            {dayEvents.length === 0 ? (
              <div className="calendar-list-empty">
                <div className="empty-state">
                  <div className="empty-state-icon">📅</div>
                  <div className="empty-state-title">Nenhum evento</div>
                  <div className="empty-state-description">
                    Não há eventos programados para este dia.
                  </div>
                  <Link href={`/agendar?date=${toDateString(currentDate)}`} className="btn btn-primary">
                    ➕ Criar Evento
                  </Link>
                </div>
              </div>
            ) : (
              <>
                {dayEvents.map(renderEventCard)}
                <div style={{ marginTop: 'var(--space-4)', display: 'flex', justifyContent: 'center' }}>
                  <Link href={`/agendar?date=${toDateString(currentDate)}`} className="btn btn-outline" style={{ width: '100%' }}>
                    ➕ Adicionar evento neste dia
                  </Link>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  };


  const handleDownloadImage = async () => {
    const printArea = document.querySelector('.print-area');
    if (!printArea) return;
    
    try {
      printArea.classList.add('generating-image');
      const canvas = await html2canvas(printArea as HTMLElement, {
        scale: 2,
        backgroundColor: '#ffffff',
        logging: false
      });
      printArea.classList.remove('generating-image');
      
      const image = canvas.toDataURL('image/png', 1.0);
      const link = document.createElement('a');
      link.download = `Agenda_${selectedMinistry}_${formatMonthYear(currentDate)}.png`;
      link.href = image;
      link.click();
    } catch (err) {
      console.error('Error generating image', err);
      printArea.classList.remove('generating-image');
    }
  };

  const renderMinistryAgenda = () => {
    let filteredEvents = events;
    let columns = ['Data', 'Evento'];
    
    if (selectedMinistry === 'anciao') {
      filteredEvents = events.filter(e => e.event_type?.name?.toLowerCase().includes('culto'));
      columns.push('Pregador');
    } else if (selectedMinistry === 'sonoplastia') {
      filteredEvents = events.filter(e => e.needs_sound || e.event_type?.name?.toLowerCase().includes('culto'));
      columns.push('Sonoplasta');
    } else if (selectedMinistry === 'musica') {
      filteredEvents = events.filter(e => e.event_type?.name?.toLowerCase().includes('culto'));
      columns.push('Responsável da Música', 'Cantor / Solo');
    } else if (selectedMinistry === 'diacono') {
      filteredEvents = events.filter(e => e.event_type?.name?.toLowerCase().includes('culto'));
      columns.push('Recolher Ofertas/Dízimos');
    } else if (selectedMinistry === 'escola_sabatina') {
      filteredEvents = events.filter(e => e.event_type?.name?.toLowerCase().includes('culto') || e.event_type?.name?.toLowerCase().includes('sabatina'));
      columns.push('Escola Sabatina / Professores');
    }

    const renderMinistryCalendarGrid = (monthDate: Date, isTrimester: boolean, monthIndex: number = 0) => {
        const days = getMonthDays(monthDate.getFullYear(), monthDate.getMonth());
        const weekdays = isTrimester ? ['Domingo', 'Quarta', 'Sábado'] : ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

        const weeks: Date[][] = [];
        for (let i = 0; i < days.length; i += 7) {
            weeks.push(days.slice(i, i + 7));
        }

        return (
          <div key={monthDate.toISOString()} className={isTrimester ? 'print-trimester-compact' : 'print-page-break'} style={{ marginBottom: isTrimester ? 'var(--space-2)' : 'var(--space-8)' }}>
            <h3 style={{ borderBottom: '1px solid var(--border)', paddingBottom: 'var(--space-1)', marginBottom: 'var(--space-2)', textAlign: 'center' }}>
              {formatMonthYear(monthDate)}
            </h3>
            <div className="calendar-grid" style={isTrimester ? { gridTemplateColumns: `repeat(3, 1fr)` } : {}}>
                {weekdays.map(day => (
                  <div key={day} className="calendar-weekday" style={{ padding: '8px' }}>{day}</div>
                ))}
                {weeks.flatMap(week => {
                    const renderCell = (mainDay: Date, daysToInclude: Date[], colKey: string) => {
                        const isCurrentMonth = mainDay.getMonth() === monthDate.getMonth();
                        
                        // Aggregate events
                        let cellEvents: ChurchEvent[] = [];
                        daysToInclude.forEach(d => {
                            const evs = getEventsForDate(d).filter(e => {
                                if (selectedMinistry === 'anciao') return e.event_type?.name?.toLowerCase().includes('culto');
                                if (selectedMinistry === 'sonoplastia') return e.needs_sound || e.event_type?.name?.toLowerCase().includes('culto');
                                if (selectedMinistry === 'musica') return e.event_type?.name?.toLowerCase().includes('culto');
                                if (selectedMinistry === 'diacono') return e.event_type?.name?.toLowerCase().includes('culto');
                                if (selectedMinistry === 'escola_sabatina') return e.event_type?.name?.toLowerCase().includes('culto') || e.event_type?.name?.toLowerCase().includes('sabatina');
                                return true;
                            });
                            cellEvents = [...cellEvents, ...evs];
                        });

                        if (!isCurrentMonth) {
                          return <div key={colKey} className="calendar-day" style={{ background: 'transparent' }}></div>;
                        }

                        return (
                            <div
                              key={colKey}
                              className={`calendar-day ${isToday(mainDay) ? 'today' : ''}`}
                            >
                              <div className="calendar-day-header" style={{ display: 'flex', justifyContent: 'flex-start' }}>
                                <span className="calendar-day-number" style={{ fontWeight: 'bold' }}>
                                   {mainDay.getDate()}
                                </span>
                              </div>
                              <div className="calendar-day-events">
                                {cellEvents.length === 0 ? (
                                  [0, 3, 6].includes(mainDay.getDay()) ? (
                                    <div className="calendar-event-pill" style={{ background: '#e5e7eb', color: '#6b7280', padding: isTrimester ? '2px 4px' : '6px', textAlign: 'center', fontStyle: 'italic', fontSize: isTrimester ? '0.75rem' : '0.8rem', opacity: 0.7 }}>
                                      A Definir
                                    </div>
                                  ) : null
                                ) : (
                                  cellEvents.map(ev => {
                                     let text = ev.title;
                                     let subText = '';

                                     if (selectedMinistry === 'anciao') {
                                       const preacherRole = ev.participants?.find(p => p.role?.name?.toLowerCase().includes('pregador'));
                                       text = ev.preacher?.name || preacherRole?.person?.name || 'A Definir';
                                     } else if (selectedMinistry === 'sonoplastia') {
                                       const soundRole = ev.participants?.find(p => p.role?.name?.toLowerCase().includes('sonoplasta'));
                                       text = ev.sound_person?.name || soundRole?.person?.name || 'A Definir';
                                     } else if (selectedMinistry === 'musica') {
                                       const worshipRole = ev.participants?.find(p => p.role?.name?.toLowerCase().includes('louvor') || p.role?.name?.toLowerCase().includes('música'));
                                       text = ev.worship_leader?.name || worshipRole?.person?.name || 'A Definir';
                                       
                                       const soloRoles = ev.participants?.filter(p => p.role?.name?.toLowerCase().includes('solo') || p.role?.name?.toLowerCase().includes('cantor')) || [];
                                       const nameSolo = soloRoles.map(r => r.person?.name).filter(Boolean).join(', ');
                                       if (nameSolo) subText = nameSolo;
                                     } else if (selectedMinistry === 'diacono') {
                                       const dRoles = ev.participants?.filter(p => p.role?.name?.toLowerCase().includes('diácono') || p.role?.name?.toLowerCase().includes('diacon') || p.role?.name?.toLowerCase().includes('oferta')) || [];
                                       text = dRoles.map(r => r.person?.name).filter(Boolean).join(', ') || 'A Definir';
                                     } else if (selectedMinistry === 'escola_sabatina') {
                                       const esRoles = ev.participants?.filter(p => p.role?.name?.toLowerCase().includes('sabatina') || p.role?.name?.toLowerCase().includes('abertura')) || [];
                                       text = esRoles.map(r => r.person?.name).filter(Boolean).join(', ') || 'A Definir';
                                     }

                                    return (
                                      <div
                                        key={ev.id}
                                        className="calendar-event-pill"
                                        style={{
                                          background: isTrimester ? ['#4f46e5', '#3b82f6', '#0ea5e9'][monthIndex % 3] : (ev.event_type?.color || 'var(--primary)'),
                                          color: 'white',
                                          flexDirection: 'column',
                                          alignItems: 'flex-start',
                                          padding: '6px',
                                          whiteSpace: 'normal',
                                          height: 'auto',
                                          gap: '4px'
                                        }}
                                      >
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '4px' }}>
                                          <div style={{ fontWeight: 'bold', fontSize: isTrimester ? '0.9rem' : '0.8rem', lineHeight: '1.1', flex: 1 }}>{text}</div>
                                          <div style={{ fontSize: isTrimester ? '0.8rem' : '0.7rem', opacity: 0.9, fontWeight: 500, whiteSpace: 'nowrap' }}>{formatTime(ev.start_time)}</div>
                                        </div>
                                        {subText && <div style={{ fontSize: '0.75rem', opacity: 0.9, fontStyle: 'italic', lineHeight: '1.1' }}>🎤 {subText}</div>}
                                        {!isTrimester && <div style={{ fontSize: '0.65rem', opacity: 0.8, marginTop: '2px' }}>{ev.title}</div>}
                                      </div>
                                    )
                                  })
                                )}
                              </div>
                            </div>
                        );
                    };

                    const cells = [];
                    if (isTrimester) {
                        cells.push(renderCell(week[0], [week[0]], week[0].toISOString() + 'dom'));
                        cells.push(renderCell(week[3], [week[1], week[2], week[3], week[4], week[5]], week[0].toISOString() + 'qua'));
                        cells.push(renderCell(week[6], [week[6]], week[0].toISOString() + 'sab'));
                    } else {
                        week.forEach(day => cells.push(renderCell(day, [day], day.toISOString())));
                    }
                    return cells;
                })}
            </div>
          </div>
        );
    };

    const renderMinistryAgendas = () => {
       const monthsToRender = [];
       if (printPeriod === 'mes') {
           monthsToRender.push(currentDate);
       } else {
           const currentMonthIndex = currentDate.getMonth();
           const quarterStartMonthIndex = Math.floor(currentMonthIndex / 3) * 3;
           
           for (let i = 0; i < 3; i++) {
               monthsToRender.push(new Date(currentDate.getFullYear(), quarterStartMonthIndex + i, 1));
           }
       }
       return monthsToRender.map((m, i) => renderMinistryCalendarGrid(m, printPeriod === 'trimestre', i));
    };

    return (
      <div className="ministry-agenda-container">
        <div className="print-hide" style={{ display: 'flex', gap: 'var(--space-4)', marginBottom: 'var(--space-4)', flexWrap: 'wrap', alignItems: 'center' }}>
          
          {(roles.includes('admin') || roles.length > 1) && (
            <select 
              className="form-select" 
              style={{ width: 'auto' }}
              value={selectedMinistry} 
              onChange={e => setSelectedMinistry(e.target.value)}
            >
              {(roles.includes('admin') || roles.includes('anciao')) && <option value="anciao">Ancião (Pregadores)</option>}
              {(roles.includes('admin') || roles.includes('musica')) && <option value="musica">Música</option>}
              {(roles.includes('admin') || roles.includes('sonoplastia')) && <option value="sonoplastia">Sonoplastia</option>}
              {(roles.includes('admin') || roles.includes('diacono')) && <option value="diacono">Diaconato</option>}
              {(roles.includes('admin') || roles.includes('escola_sabatina')) && <option value="escola_sabatina">Escola Sabatina</option>}
            </select>
          )}

          <div style={{ display: 'flex', gap: 'var(--space-1)' }}>
            <button className="calendar-nav-btn" onClick={() => navigate(-1)}>◀</button>
            <button className="calendar-nav-btn" onClick={goToday}>Hoje</button>
            <button className="calendar-nav-btn" onClick={() => navigate(1)}>▶</button>
          </div>

          <div style={{ display: 'flex', gap: 'var(--space-2)', background: 'var(--bg-secondary)', padding: '4px', borderRadius: 'var(--radius-md)', marginLeft: 'var(--space-2)' }}>
            <button 
              className={`btn btn-sm ${printPeriod === 'mes' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setPrintPeriod('mes')}
            >Mês Atual</button>
            <button 
              className={`btn btn-sm ${printPeriod === 'trimestre' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setPrintPeriod('trimestre')}
            >Trimestre</button>
          </div>

          <div style={{ flex: 1 }} />

          <div style={{ display: 'flex', gap: '8px' }}>
            <button className="btn btn-secondary" onClick={handleDownloadImage}>
              📸 Imagem
            </button>
            <button className="btn btn-secondary" onClick={() => window.print()}>
              🖨️ PDF
            </button>
          </div>
        </div>

        {/* This block is optimized for printing */}
        <div className="print-area">
          <div className="print-header" style={{ display: 'none', marginBottom: '20px', textAlign: 'center' }}>
            <h2 style={{ fontSize: '1.5rem', marginBottom: '8px' }}>
              Agenda Específica - {
                selectedMinistry === 'anciao' ? 'Pregadores' :
                selectedMinistry === 'musica' ? 'Ministério da Música' :
                selectedMinistry === 'sonoplastia' ? 'Sonoplastia' :
                selectedMinistry === 'escola_sabatina' ? 'Escola Sabatina' : 'Diaconato'
              }
            </h2>
            <p style={{ fontSize: '1.1rem', color: '#555' }}>
              {printPeriod === 'mes' ? formatMonthYear(currentDate) : `Trimestre (${formatMonthYear(currentDate)} - ${formatMonthYear(new Date(currentDate.getFullYear(), currentDate.getMonth() + 2, 1))})`}
            </p>
          </div>
          
          <div className={`print-trimester-wrapper ${printPeriod === 'trimestre' ? 'is-trimester' : ''}`}>
            {renderMinistryAgendas()}
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Header Público */}
      <header style={{ 
        backgroundColor: 'var(--surface)', 
        padding: 'var(--space-2) var(--space-4)',
        borderBottom: '1px solid var(--border)',
        position: 'sticky',
        top: 0,
        zIndex: 10,
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
          <div className="login-logo" style={{ overflow: 'hidden', width: 40, height: 40, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <img src="/logo-azul.jpg" alt="Logo" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          </div>
          <h1 className="hide-on-mobile" style={{ fontSize: '1.25rem', fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}>
            Central Santo Afonso
          </h1>
        </div>
        {user ? (
          <Link href="/minha-agenda" className="btn btn-primary btn-sm" style={{ fontWeight: 600 }}>
            Painel ADM ⚙️
          </Link>
        ) : (
          <Link href="/login" className="btn btn-ghost btn-sm" style={{ fontWeight: 600 }}>
            Login 👤
          </Link>
        )}
      </header>
      <div className="app-content">
        
        {user && hasTeam && (
          <div className="print-hide" style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: 'var(--space-6)', borderBottom: '1px solid var(--border)', paddingBottom: 'var(--space-3)' }}>
             <button 
                className={`btn ${agendaType === 'geral' ? 'btn-primary' : 'btn-ghost'}`} 
                onClick={() => { setAgendaType('geral'); setPrintPeriod('mes'); }}
             >
                📅 Agenda Geral
             </button>
             <button 
                className={`btn ${agendaType === 'especifica' ? 'btn-primary' : 'btn-ghost'}`} 
                onClick={() => setAgendaType('especifica')}
             >
                📋 {selectedMinistry === 'anciao' ? 'Agenda Ancionato' : 
                    selectedMinistry === 'sonoplastia' ? 'Agenda Sonoplastia' :
                    selectedMinistry === 'musica' ? 'Agenda Música' :
                    selectedMinistry === 'escola_sabatina' ? 'Agenda Escola Sabatina' :
                    selectedMinistry === 'diacono' ? 'Agenda Diaconato' : 'Agenda Específica'}
             </button>
          </div>
        )}

        {agendaType === 'geral' && (
        <div className="calendar-header print-hide" style={{ gap: 'var(--space-2)' }}>
          <div className="calendar-nav" style={{ flexWrap: 'wrap' }}>
            <button className="calendar-nav-btn" onClick={() => navigate(-1)} aria-label="Anterior">
              ◀
            </button>
            <button className="calendar-nav-btn" onClick={goToday}>
              Hoje
            </button>
            <button className="calendar-nav-btn" onClick={() => navigate(1)} aria-label="Próximo">
              ▶
            </button>
            <span className="calendar-current-date">{getDateLabel()}</span>
          </div>

          <div className="calendar-view-toggle">
            <button
              className={`calendar-view-btn ${view === 'month' ? 'active' : ''}`}
              onClick={() => setView('month')}
            >
              Mês
            </button>
            <button
              className={`calendar-view-btn ${view === 'week' ? 'active' : ''}`}
              onClick={() => setView('week')}
            >
              Semana
            </button>
            <button
              className={`calendar-view-btn ${view === 'day' ? 'active' : ''}`}
              onClick={() => setView('day')}
            >
              Dia
            </button>
          </div>
        </div>
        )}

        {loading ? (
          <div className="loading-page">
            <div className="spinner spinner-lg" />
            <span className="loading-text">Carregando agenda...</span>
          </div>
        ) : agendaType === 'geral' ? (
          <>
            {view === 'month' && renderMonthView()}
            {view === 'week' && renderWeekView()}
            {view === 'day' && renderDayView()}
          </>
        ) : (
          renderMinistryAgenda()
        )}

        {/* Event Detail Modal */}
        {selectedEvent && (() => {
          const { canEdit: canEditSelectedEvent, canDelete: canDeleteSelectedEvent, isCreator: isSelectedEventCreator } = canManageEvent(selectedEvent, user, roles, isLeadership);

          return (
          <div className="modal-backdrop" onClick={() => setSelectedEvent(null)}>
            <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
              <div className="modal-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1, minWidth: 0, marginRight: '12px' }}>
                  <span style={{ fontSize: '1.4rem' }}>{selectedEvent.event_type?.icon}</span>
                  {canEditSelectedEvent ? (
                    <input
                      type="text"
                      className="form-input"
                      style={{ fontWeight: 700, fontSize: '1.2rem', padding: '4px 8px', flex: 1 }}
                      value={selectedEvent.title}
                      onChange={(e) => handleUpdateEventField(selectedEvent.id, 'title', e.target.value)}
                      title="Clique para editar o título"
                    />
                  ) : (
                    <h2 className="modal-title" style={{ margin: 0, textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                      {selectedEvent.title}
                    </h2>
                  )}
                  {isSelectedEventCreator && (
                    <span className="badge badge-neutral" style={{ fontSize: '0.75rem', whiteSpace: 'nowrap' }}>
                      Criado por você
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {canDeleteSelectedEvent && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => handleDeleteEvent(selectedEvent.id)}
                      title="Excluir este evento da agenda"
                      style={{ padding: '4px 10px', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                    >
                      🗑️ Excluir
                    </button>
                  )}
                  <button className="modal-close" onClick={() => setSelectedEvent(null)}>×</button>
                </div>
              </div>
              <div className="modal-body">
                <div className="review-grid">
                  <div className="review-section" style={{ overflow: 'visible' }}>
                    <div className="review-label">Data</div>
                    <div className="review-value">
                      {canEditSelectedEvent ? (
                        <input 
                          type="date" 
                          className="form-input" 
                          style={{ padding: '4px 8px', height: 'auto', fontSize: '0.9rem' }}
                          value={selectedEvent.date} 
                          onChange={(e) => handleUpdateEventField(selectedEvent.id, 'date', e.target.value)} 
                        />
                      ) : (
                        formatDateShort(selectedEvent.date)
                      )}
                    </div>
                  </div>
                  <div className="review-section" style={{ overflow: 'visible' }}>
                    <div className="review-label">Horário</div>
                    <div className="review-value" style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                      {canEditSelectedEvent ? (
                        <>
                          <input 
                            type="time" 
                            className="form-input" 
                            style={{ padding: '4px 8px', height: 'auto', fontSize: '0.9rem', width: 'auto' }}
                            value={selectedEvent.start_time?.substring(0,5) || ''} 
                            onChange={(e) => handleUpdateEventField(selectedEvent.id, 'start_time', e.target.value)} 
                          />
                          —
                          <input 
                            type="time" 
                            className="form-input" 
                            style={{ padding: '4px 8px', height: 'auto', fontSize: '0.9rem', width: 'auto' }}
                            value={selectedEvent.end_time?.substring(0,5) || ''} 
                            onChange={(e) => handleUpdateEventField(selectedEvent.id, 'end_time', e.target.value || null)} 
                          />
                        </>
                      ) : (
                        <>
                          {formatTime(selectedEvent.start_time)}
                          {selectedEvent.end_time && ` — ${formatTime(selectedEvent.end_time)}`}
                        </>
                      )}
                    </div>
                  </div>
                  <div className="review-section" style={{ overflow: 'visible' }}>
                    <div className="review-label">Local</div>
                    <div className="review-value">
                      {canEditSelectedEvent ? (
                        <select 
                          className="form-select" 
                          style={{ padding: '4px 8px', height: 'auto', fontSize: '0.9rem' }}
                          value={selectedEvent.location_id || ''} 
                          onChange={(e) => handleUpdateEventField(selectedEvent.id, 'location_id', e.target.value || null)}
                        >
                          <option value="">Não definido</option>
                          {locations.map(loc => (
                            <option key={loc.id} value={loc.id}>{loc.name}</option>
                          ))}
                        </select>
                      ) : (
                        selectedEvent.location?.name || '—'
                      )}
                    </div>
                  </div>
                  <div className="review-section" style={{ overflow: 'visible' }}>
                    <div className="review-label">Tipo</div>
                    <div className="review-value">
                      {canEditSelectedEvent ? (
                        <select 
                          className="form-select" 
                          style={{ padding: '4px 8px', height: 'auto', fontSize: '0.9rem' }}
                          value={selectedEvent.event_type_id || ''} 
                          onChange={(e) => handleUpdateEventField(selectedEvent.id, 'event_type_id', e.target.value)}
                        >
                          {eventTypes.map(type => (
                            <option key={type.id} value={type.id}>{type.icon} {type.name}</option>
                          ))}
                        </select>
                      ) : (
                        <span className="badge badge-primary">
                          {selectedEvent.event_type?.icon} {selectedEvent.event_type?.name}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <hr style={{ border: 'none', borderTop: '1px solid var(--border-light)', margin: 'var(--space-4) 0' }} />

                {(() => {
                  const isCulto = selectedEvent.event_type?.name?.toLowerCase().includes('culto');
                  const getPersonInfo = (colValId: any, colValPerson: any, roleNames: string[]) => {
                    if (colValId) return { id: colValId, name: colValPerson?.name };
                    const p = eventParticipants.find(p => roleNames.some(rn => p.role?.name?.toLowerCase().includes(rn.toLowerCase())));
                    return p ? { id: p.person_id, name: p.person?.name } : { id: '', name: '' };
                  };
                  
                  const soundPerson = getPersonInfo(selectedEvent.sound_person_id, selectedEvent.sound_person, ['sonoplasta', 'sonoplastia']);
                  const preacher = getPersonInfo(selectedEvent.preacher_id, selectedEvent.preacher, ['pregador']);
                  const worship = getPersonInfo(selectedEvent.worship_leader_id, selectedEvent.worship_leader, ['líder de louvor', 'música', 'louvor']);
                  const responsible = getPersonInfo(selectedEvent.responsible_person_id, selectedEvent.responsible_person, ['responsável']);

                  const renderField = (label: string, personInfo: { id: string, name: string }, fieldId: string) => (
                    <div className="review-section" style={{ overflow: 'visible' }}>
                      <div className="review-label">{label}</div>
                      <div className="review-value">
                        {user ? (
                          <PersonSelect 
                            value={personInfo.id} 
                            onChange={(val) => handleUpdateEventField(selectedEvent.id, fieldId, val)} 
                            placeholder="Definir..." 
                          />
                        ) : (
                          <span style={{ fontWeight: 500, color: personInfo.name ? 'inherit' : 'var(--text-tertiary)' }}>
                            {personInfo.name || 'A Definir...'}
                          </span>
                        )}
                      </div>
                    </div>
                  );

                  return (
                    <div className="review-grid">
                      {(isCulto || soundPerson.id) && renderField('🔊 Sonoplastia', soundPerson, 'sound_person_id')}
                      {(isCulto || preacher.id) && renderField('🎤 Pregador', preacher, 'preacher_id')}
                      {(isCulto || worship.id) && renderField('🎵 Louvor', worship, 'worship_leader_id')}
                      {renderField('👤 Responsável', responsible, 'responsible_person_id')}
                    </div>
                  );
                })()}

                {/* FUNÇÕES EXTRAS (LITURGIA/ESCALAS) */}
                {(() => {
                  
                  const isSabado = selectedEvent.title.toLowerCase().includes('sáb') || selectedEvent.title.toLowerCase().includes('sabado');
                  const isCulto = selectedEvent.event_type?.name?.toLowerCase().includes('culto');
                  const baseVirtualRoles = isCulto ? ['Cantor(a) Solo', ...(isSabado ? ['Escola Sabatina', 'História das Crianças', 'Ofertas', 'Anúncios'] : [])] : (isSabado ? ['Escola Sabatina', 'História das Crianças', 'Ofertas', 'Anúncios'] : []);
                  
                  const displayedRoles: any[] = [];
                  const standardRoles = ['Pregador', 'Pregador(a)', 'Ancião', 'Diácono', 'Diaconisa', 'Diácono/Diaconisa', 'Sonoplasta', 'Cantor', 'Líder de Louvor', 'Instrumentista', 'Pianista', 'Violonista', 'Cantor(a) Congregacional', 'Responsável', 'Diretor'];

                  baseVirtualRoles.forEach(vr => {
                     const ep = eventParticipants.find(p => p.role?.name === vr);
                     if (ep) {
                         displayedRoles.push({ roleName: vr, roleId: ep.role_id, personId: ep.person_id, personName: ep.person?.name, epId: ep.id });
                     } else {
                         const roleObj = availableRoles.find(r => r.name === vr);
                         displayedRoles.push({ roleName: vr, roleId: roleObj?.id });
                     }
                  });

                  eventParticipants.forEach(ep => {
                     if (!standardRoles.includes(ep.role?.name) && !baseVirtualRoles.includes(ep.role?.name)) {
                         displayedRoles.push({ roleName: ep.role?.name, roleId: ep.role_id, personId: ep.person_id, personName: ep.person?.name, epId: ep.id });
                     }
                  });
                  
                  // If not authenticated, only show the non-empty virtual roles or standard roles as text, don't allow edits
                  if (!user) {
                    const populatedRoles = displayedRoles.filter(dr => dr.personName);
                    if (populatedRoles.length === 0) return null;
                    return (
                      <div className="review-grid" style={{ marginTop: 'var(--space-2)' }}>
                        {populatedRoles.map((dr, idx) => (
                          <div key={idx} className="review-section">
                            <div className="review-label">✨ {dr.roleName === 'Cantor(a) Solo' ? '🎤 Mensagem Musical' : dr.roleName}</div>
                            <div className="review-value">
                              <span style={{ fontWeight: 500 }}>{dr.personName}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    );
                  }

                  return (
                    <>
                      {displayedRoles.length > 0 && (
                        <div className="review-grid" style={{ marginTop: 'var(--space-2)' }}>
                          {displayedRoles.map((dr, idx) => (
                            <div key={idx} className="review-section" style={{ overflow: 'visible' }}>
                              <div className="review-label">✨ {dr.roleName === 'Cantor(a) Solo' ? '🎤 Mensagem Musical / Solo' : dr.roleName}</div>
                              <div className="review-value">
                                {dr.roleId ? (
                                  <PersonSelect 
                                    value={dr.personId || ''} 
                                    onChange={(val) => handleUpdateExtraRole(dr.epId, selectedEvent.id, dr.roleId, val)} 
                                    placeholder="Definir..." 
                                  />
                                ) : (
                                  <span style={{ color: 'var(--text-danger)' }}>Erro: Função não cadastrada</span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {(true) && (
                        <div style={{ marginTop: 'var(--space-4)' }}>
                          {!addingExtraRole ? (
                            <button className="btn btn-ghost btn-sm" onClick={() => setAddingExtraRole(true)} style={{ color: 'var(--primary)', fontWeight: 600 }}>
                              + Adicionar Função Extra
                            </button>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', padding: 'var(--space-3)', backgroundColor: 'var(--background-secondary)', borderRadius: 'var(--radius-md)' }}>
                              <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Nova Função Extra</div>
                              <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
                                <select 
                                  className="form-input" 
                                  value={newExtraRoleId}
                                  onChange={(e) => setNewExtraRoleId(e.target.value)}
                                  style={{ flex: 1 }}
                                >
                                  <option value="">Selecione a função...</option>
                                  {availableRoles.filter(r => !standardRoles.includes(r.name) && !displayedRoles.find(dr => dr.roleId === r.id)).map(r => (
                                    <option key={r.id} value={r.id}>{r.name}</option>
                                  ))}
                                </select>
                                
                                {newExtraRoleId && (
                                  <div style={{ flex: 1 }}>
                                    <PersonSelect 
                                      value=""
                                      onChange={(val) => {
                                         if (val) {
                                            handleUpdateExtraRole(undefined, selectedEvent.id, newExtraRoleId, val);
                                            setAddingExtraRole(false);
                                            setNewExtraRoleId('');
                                         }
                                      }}
                                      placeholder="Escolher pessoa..."
                                    />
                                  </div>
                                )}
                                
                                <button className="btn btn-ghost btn-sm" onClick={() => { setAddingExtraRole(false); setNewExtraRoleId(''); }}>Cancelar</button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}

                {selectedEvent.description && (
                  <div className="review-section mt-4">
                    <div className="review-label">Descrição</div>
                    <div className="review-value">{selectedEvent.description}</div>
                  </div>
                )}

                {selectedEvent.notes && (
                  <div className="review-section mt-4">
                    <div className="review-label">Observações</div>
                    <div className="review-value">{selectedEvent.notes}</div>
                  </div>
                )}
              </div>
              {user && (
                <div className="modal-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div>
                    {canDeleteSelectedEvent && (
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => handleDeleteEvent(selectedEvent.id)}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 600 }}
                      >
                        🗑️ Excluir Evento
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    {canEditSelectedEvent && (
                      <Link
                        href={`/eventos/${selectedEvent.id}/editar`}
                        className="btn btn-secondary"
                      >
                        ✏️ Editar
                      </Link>
                    )}
                    {selectedEvent.event_type?.name?.toLowerCase().includes('culto') && (
                      <Link
                        href={`/eventos/${selectedEvent.id}/liturgia`}
                        className="btn btn-secondary"
                      >
                        📜 Liturgia
                      </Link>
                    )}
                    <Link
                      href={`/eventos/${selectedEvent.id}`}
                      className="btn btn-primary"
                    >
                      Ver Detalhes
                    </Link>
                  </div>
                </div>
              )}
            </div>
          </div>
          );
        })()}
      </div>
    </>
  );
}
