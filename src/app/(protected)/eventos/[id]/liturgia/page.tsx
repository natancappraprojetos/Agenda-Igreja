'use client';

import { useEffect, useState, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { useToast } from '@/lib/hooks/useToast';
import { useAuth } from '@/lib/hooks/useAuth';
import { createLiturgyAdmin, saveLiturgyItemsAdmin } from '@/app/actions';
import PersonSelect from '@/components/ui/PersonSelect';
import { calculateLiturgyTimes, formatTime } from '@/lib/utils/liturgy-calculator';
import { formatDateShort } from '@/lib/utils/dates';
import html2canvas from 'html2canvas';
import Header from '@/components/layout/Header';

interface LocalLiturgyItem {
  id?: string;
  title: string;
  duration_minutes: number;
  order_index: number;
  person_id?: string | null;
  person_name?: string;
  calculated_time?: string;
  emoji?: string;
  notes?: string;
  is_list?: boolean;
  list_data?: { leader?: string; singers: string; songs: string[] };
  is_offering?: boolean;
  offering_data?: { diacono1?: string; diacono2?: string; oracao?: string };
}

function fixCapitalization(str: string): string {
  const lowercaseWords = ['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'em'];
  return str
    .split(/\s+/)
    .map((word, idx) => {
      const lower = word.toLowerCase();
      if (idx > 0 && lowercaseWords.includes(lower)) {
        return lower;
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

const CHURCH_NAME_OVERRIDES: Record<string, string> = {
  'maria eduarda souza tomaz': 'Maria Eduarda',
  'maria eduarda souza': 'Maria Eduarda',
  'maria eduarda tomaz': 'Maria Eduarda',
  'maria eduarda': 'Maria Eduarda',
  'felipe emilio de quadros': 'Felipe Quadros',
  'felipe emílio de quadros': 'Felipe Quadros',
  'felipe de quadros': 'Felipe Quadros',
  'felipe quadros': 'Felipe Quadros',
  'carlos alberto cordeiro': 'Carlos Alberto',
  'carlos alberto': 'Carlos Alberto',
  'natan cappra de oliveira': 'Natan Cappra',
  'natan cappra': 'Natan Cappra',
  'dennis vinicius rodrigues de almeida': 'Dennis Vinicius',
  'dennis vinicius': 'Dennis Vinicius',
  'hiago augusto fortes': 'Hiago Fortes',
  'alisson mateus ermel': 'Alisson Ermel',
  'sheila de matos': 'Sheila de Matos',
  'william de borba': 'William de Borba',
  'rejane sueli da rosa': 'Rejane Sueli',
  'tiago rodrigues da luz': 'Tiago Rodrigues',
  'roger dos santos cordeiro': 'Roger Cordeiro',
};

function formatName(name: string): string {
  if (!name) return '';
  const trimmed = name.trim();

  // 1. Se tem ' e ' ou ' & ' (casais, duplas, parcerias: ex: "Felipe e Aline", "Jurema e a Soelsi") -> manter completo
  if (/\s+(e|&)\s+/i.test(trimmed)) {
    return fixCapitalization(trimmed);
  }

  // 2. Se for grupo, banda, trio, ministério, coral, equipe, etc. -> manter completo
  const groupPattern = /^(trio|grupo|banda|quarteto|coral|equipe|minist[eé]rio|conjunto|fam[ií]lia|dupla|jovens|professores|professor|pastores|pastor|anci[aã]os|anci[aã]o|di[aá]conos|diaconisas|desbravadores|aventureiros)\b/i;
  if (groupPattern.test(trimmed)) {
    return fixCapitalization(trimmed);
  }

  // 3. Override direto da igreja
  const lowerKey = trimmed.toLowerCase();
  if (CHURCH_NAME_OVERRIDES[lowerKey]) {
    return CHURCH_NAME_OVERRIDES[lowerKey];
  }

  const parts = trimmed.split(/\s+/);
  if (parts.length <= 1) return fixCapitalization(trimmed);

  const prepositions = ['de', 'da', 'do', 'das', 'dos'];
  const firstLower = parts[0].toLowerCase();
  const secondLower = parts[1].toLowerCase();

  // 4. Início de nome composto (ex: Maria Eduarda, Carlos Alberto, Dennis Vinicius, Ana Paula) -> apenas nome composto!
  const COMPOUND_STARTERS = [
    'maria', 'ana', 'joão', 'joao', 'josé', 'jose', 'carlos', 'luiz', 'luís', 'luis',
    'pedro', 'paulo', 'dennis', 'denis', 'bruna', 'victor', 'vitor', 'marcos', 'marcus',
    'clara', 'laura', 'sophia', 'sofia', 'alice', 'beatriz', 'rejane'
  ];
  if (COMPOUND_STARTERS.includes(firstLower) && !prepositions.includes(secondLower)) {
    return fixCapitalization(`${parts[0]} ${parts[1]}`);
  }

  // 5. Nome do meio (ex: Felipe Emilio de Quadros -> Felipe Quadros)
  const MIDDLE_GIVEN_NAMES = [
    'emilio', 'emílio', 'augusto', 'mateus', 'matheus', 'eduardo', 'henrique',
    'gabriel', 'alexandre', 'fernando', 'guilherme', 'felipe', 'vinicius', 'vinícius'
  ];
  if (parts.length >= 3 && MIDDLE_GIVEN_NAMES.includes(secondLower)) {
    const lastWord = parts[parts.length - 1];
    return fixCapitalization(`${parts[0]} ${lastWord}`);
  }

  // 6. Preposição no segundo termo (ex: Sheila de Matos, William de Borba)
  if (prepositions.includes(secondLower) && parts.length >= 3) {
    return fixCapitalization(`${parts[0]} ${parts[1]} ${parts[2]}`);
  }

  // 7. Padrão: Primeiro Nome + Primeiro Sobrenome (ex: Natan Cappra de Oliveira -> Natan Cappra)
  return fixCapitalization(`${parts[0]} ${parts[1]}`);
}

function isCongregationalPraise(title: string): boolean {
  const t = (title || '').toLowerCase();
  return t.includes('congregaciona') || 
         t.includes('momento de louvor') || 
         t.includes('louvor inicial') || 
         t.includes('cânticos') || 
         t.includes('canticos');
}

function isFinalPraise(title: string): boolean {
  const t = (title || '').toLowerCase();
  return t.includes('louvor final') || t.includes('hino final');
}

function isSpecialPraiseItem(title: string): boolean {
  const t = (title || '').toLowerCase();
  if (isCongregationalPraise(t) || isFinalPraise(t) || t.includes('hino inicial')) return false;
  return t.includes('solo') || 
         t.includes('louvor especial') || 
         t.includes('música especial') || 
         t.includes('musica especial') || 
         t.includes('mensagem musical');
}

function isMusicalItem(title: string): boolean {
  const t = (title || '').toLowerCase();
  return isCongregationalPraise(t) || 
         isFinalPraise(t) ||
         t.includes('louvor') || 
         t.includes('cântico') || 
         t.includes('cantico') || 
         t.includes('música') || 
         t.includes('musica') || 
         t.includes('hino') || 
         t.includes('solo');
}

function isOfferingItem(title: string): boolean {
  const t = (title || '').toLowerCase();
  return t.includes('oferta') || t.includes('provai') || t.includes('fidelidade') || t.includes('dízimo') || t.includes('dizimo');
}

function isSaturdayEvent(eventDate?: string, eventTitle?: string): boolean {
  if (eventDate) {
    const d = new Date(eventDate.includes('T') ? eventDate : eventDate + 'T00:00:00');
    if (!isNaN(d.getTime()) && d.getDay() === 6) return true;
  }
  const t = (eventTitle || '').toLowerCase();
  return t.includes('sábado') || t.includes('sabado');
}

function formatPraiseTeam(leader?: string, singers?: string): string {
  const cleanLeader = leader ? formatName(leader.trim()) : '';
  const cleanSingers = singers ? singers.trim() : '';

  if (cleanLeader && cleanSingers) {
    if (cleanLeader.toLowerCase() === cleanSingers.toLowerCase()) {
      return cleanLeader;
    }
    return `Responsável: ${cleanLeader} | Cantores: ${cleanSingers}`;
  }

  if (cleanLeader) {
    return cleanLeader;
  }

  if (cleanSingers) {
    if (cleanSingers.toLowerCase().startsWith('cantor') || cleanSingers.toLowerCase().startsWith('equipe')) {
      return cleanSingers;
    }
    return `Cantores: ${cleanSingers}`;
  }

  return '';
}

function parsePraiseTeam(rawSingers?: string, rawLeader?: string): { leader: string; singers: string } {
  let leader = (rawLeader || '').trim();
  let singers = (rawSingers || '').trim();

  if (!leader && singers) {
    if (singers.includes('|') || /^(respons[aá]vel|equipe|cantores|vocal):/i.test(singers)) {
      const segments = singers.split('|').map(s => s.trim());
      let parsedLeader = '';
      let parsedSingers = '';
      for (const seg of segments) {
        if (/^respons[aá]vel:/i.test(seg)) {
          parsedLeader = seg.replace(/^respons[aá]vel:\s*/i, '').trim();
        } else if (/^(equipe|cantores|vocal):/i.test(seg)) {
          parsedSingers = seg.replace(/^(equipe|cantores|vocal):\s*/i, '').trim();
        } else if (!parsedLeader) {
          parsedLeader = seg;
        } else if (!parsedSingers) {
          parsedSingers = seg;
        }
      }
      leader = parsedLeader;
      singers = parsedSingers;
    } else {
      leader = singers;
      singers = '';
    }
  }

  return { leader, singers };
}

function formatOfferingNames(data?: { diacono1?: string; diacono2?: string; oracao?: string }): string {
  if (!data) return '';
  const parts = [];
  const diaconos = [data.diacono1, data.diacono2].filter(Boolean).map(n => formatName(n!.trim())).filter(Boolean);
  if (diaconos.length > 0) {
    parts.push(diaconos.length === 1 ? `Recolhe: ${diaconos[0]}` : `Recolhem: ${diaconos.join(' e ')}`);
  }
  if (data.oracao && data.oracao.trim()) {
    parts.push(`Oração: ${formatName(data.oracao.trim())}`);
  }
  return parts.join(' | ');
}

function syncFinalPraiseWithSpecialPraise(itemsList: LocalLiturgyItem[]): LocalLiturgyItem[] {
  const hasActiveSpecialPraise = itemsList.some(it => isSpecialPraiseItem(it.title) && !isNoOne(it));
  const congItem = itemsList.find(it => isCongregationalPraise(it.title));
  const congLeader = congItem?.list_data?.leader || '';
  const congSingers = congItem?.list_data?.singers || '';

  return itemsList.map(it => {
    if (!isFinalPraise(it.title)) return it;
    if (!hasActiveSpecialPraise) {
      const existingSongs = it.list_data?.songs || [];
      const singleSong = existingSongs.length > 0 && existingSongs[0]?.trim() ? [existingSongs[0]] : [''];
      return {
        ...it,
        is_list: true,
        person_id: null,
        person_name: '',
        list_data: {
          leader: it.list_data?.leader || congLeader,
          singers: it.list_data?.singers || congSingers,
          songs: singleSong,
        }
      };
    }
    return it;
  });
}

export const isNoOne = (item: LocalLiturgyItem) => {
  const pName = (item.person_name || '').trim().toLowerCase();
  const notes = (item.notes || '').trim().toLowerCase();
  const leader = (item.list_data?.leader || '').trim().toLowerCase();
  const singers = (item.list_data?.singers || '').trim().toLowerCase();
  const d1 = (item.offering_data?.diacono1 || '').trim().toLowerCase();
  return pName === 'não haverá' ||
    pName === 'nao havera' ||
    pName === 'sem responsável' ||
    pName === 'sem responsavel' ||
    pName === 'ninguém' ||
    pName === 'ninguem' ||
    pName === 'dispensado' ||
    notes === 'sem_responsavel' ||
    leader === 'não haverá' ||
    leader === 'dispensado' ||
    singers === 'não haverá' ||
    singers === 'sem responsável' ||
    singers === 'ninguém' ||
    singers === 'dispensado' ||
    d1 === 'não haverá' ||
    d1 === 'nao havera' ||
    d1 === 'dispensado';
};

export const isItemPending = (item: LocalLiturgyItem, isSaturday: boolean = false) => {
  if (isNoOne(item)) return false;

  if (item.is_list) {
    return !item.list_data?.leader?.trim() && !item.list_data?.singers?.trim();
  }

  if (item.is_offering || isOfferingItem(item.title)) {
    const off = item.offering_data;
    if (off) {
      if (isSaturday) {
        return !off.diacono1?.trim() && !off.diacono2?.trim() && !off.oracao?.trim();
      } else {
        return !off.diacono1?.trim() && !off.diacono2?.trim() && !off.oracao?.trim() && !item.person_name?.trim();
      }
    }
  }

  return !item.person_id && !item.person_name?.trim();
};

export default function LiturgyBuilderPage() {
  const params = useParams();
  const eventId = params.id as string;
  const router = useRouter();

  const [event, setEvent] = useState<any>(null);
  const [liturgyId, setLiturgyId] = useState<string | null>(null);
  const [items, setItems] = useState<LocalLiturgyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [churchPeople, setChurchPeople] = useState<{ id: string; name: string }[]>([]);

  const supabase = createClient();
  const { addToast } = useToast();
  const { user } = useAuth();

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      // 1. Fetch Event with Participants
      const { data: evData, error: evError } = await supabase
        .from('events')
        .select(`
          *,
          preacher:people!events_preacher_id_fkey(id, name),
          worship_leader:people!events_worship_leader_id_fkey(id, name),
          sound_person:people!events_sound_person_id_fkey(id, name),
          responsible_person:people!events_responsible_person_id_fkey(id, name),
          event_needs(need_type:event_needs_types(name)),
          participants:event_participants(
            person_id,
            role:roles(name),
            person:people(name)
          ),
          sub_events:events(
            id,
            title,
            event_types(name),
            ministries(name),
            responsible_person:people!events_responsible_person_id_fkey(name)
          )
        `)
        .eq('id', eventId)
        .single();

      if (evError) throw evError;
      setEvent(evData);

      // Fetch church people for datalists/autocomplete
      const { data: pData } = await supabase
        .from('people')
        .select('id, name')
        .eq('is_active', true)
        .order('name');
      if (pData) setChurchPeople(pData);

      // 2. Check if Liturgy exists
      const { data: litData } = await supabase
        .from('liturgies')
        .select('*')
        .eq('event_id', eventId)
        .maybeSingle();

      if (litData) {
        setLiturgyId(litData.id);
        // Fetch items
        const { data: itemsData } = await supabase
          .from('liturgy_items')
          .select('*, person:people(name)')
          .eq('liturgy_id', litData.id)
          .order('order_index');

        if (itemsData && itemsData.length > 0) {
          const findPerson = (roleNames: string[]) => {
            const p = evData.participants?.find((p: any) => roleNames.some(rn => p.role?.name?.toLowerCase()?.includes(rn.toLowerCase())));
            return p ? { id: p.person_id, name: p.person?.name } : null;
          };
          const findPeopleNames = (roleNames: string[]) => {
            const pList = evData.participants?.filter((p: any) => roleNames.some(rn => p.role?.name?.toLowerCase()?.includes(rn.toLowerCase())));
            if (pList && pList.length > 0) return pList.map((p: any) => p.person?.name).join(', ');
            return null;
          };

          const mapped = itemsData.map(i => {
            let pId = i.responsible_person_id;
            let pName = i.person?.name;
            const t = (i.title || '').toLowerCase();
            const solo = findPerson(['Solo', 'Cantor', 'Cantor(a) Solo']);

            if (t.includes('sermão') || t.includes('pregação') || t.includes('oração final')) {
              if (!pId && evData.preacher_id) { pId = evData.preacher_id; pName = evData.preacher?.name; }
            } else if (t.includes('mensagem musical') || t.includes('música especial') || t.includes('louvor especial (solo)')) {
              if (!pId && solo) { pId = solo.id; pName = solo.name; }
            } else if (t.includes('louvor final')) {
              if (!pId) {
                if (solo) { pId = solo.id; pName = solo.name; }
                else if (evData.worship_leader_id) { pId = evData.worship_leader_id; pName = evData.worship_leader?.name; }
              }
            } else if (t.includes('louvores congregacionais') || t.includes('momento de louvor') || isCongregationalPraise(t)) {
              if (!pId && evData.worship_leader_id) { pId = evData.worship_leader_id; pName = evData.worship_leader?.name; }
            } else if (t.includes('louvor inicial') || t === 'louvor') {
              if (!pId && evData.worship_leader_id) { pId = evData.worship_leader_id; pName = evData.worship_leader?.name; }
            } else if (t.includes('oferta') || t.includes('fidelidade')) {
              const p = findPerson(['Oferta']);
              if (!pId && p) { pId = p.id; pName = p.name; }
            } else if (t.includes('história') || t.includes('criança')) {
              const p = findPerson(['História', 'Criança']);
              if (!pId && p) { pId = p.id; pName = p.name; }
            } else if (t.includes('anúncio')) {
              const p = findPerson(['Anúncios', 'Responsável']);
              if (!pId && p) { pId = p.id; pName = p.name; }
              else if (!pId && evData.responsible_person_id) { pId = evData.responsible_person_id; pName = evData.responsible_person?.name; }
            } else if (t.includes('sabatina') || t.includes('lição') || t.includes('pastoreio')) {
              const p = findPerson(['Sabatina']);
              if (!pId && p) { pId = p.id; pName = p.name; }
            }

            let isList = false;
            let listData = { leader: '', singers: '', songs: ['', ''] };
            let textNotes = i.notes || '';
            let isOffering = false;
            let offeringData = { diacono1: '', diacono2: '', oracao: '' };

            if (textNotes.trim().startsWith('{') && textNotes.trim().endsWith('}')) {
              try {
                const parsed = JSON.parse(textNotes);
                if (parsed.songs && Array.isArray(parsed.songs)) {
                  const praise = parsePraiseTeam(parsed.singers, parsed.leader);
                  listData = {
                    leader: praise.leader,
                    singers: praise.singers,
                    songs: parsed.songs.length > 0 ? parsed.songs : ['', '']
                  };
                  isList = true;
                  textNotes = '';
                } else if (parsed.type === 'offering' || parsed.diacono1 !== undefined || parsed.oracao !== undefined) {
                  isOffering = true;
                  offeringData = {
                    diacono1: parsed.diacono1 || '',
                    diacono2: parsed.diacono2 || '',
                    oracao: parsed.oracao || ''
                  };
                  textNotes = parsed.obs || '';
                }
              } catch (e) { }
            } else if (isCongregationalPraise(t)) {
              isList = true;
              if (textNotes.trim()) {
                listData.songs = [textNotes.trim()];
                textNotes = '';
              }
            } else if (isOfferingItem(t)) {
              isOffering = true;
              offeringData = {
                diacono1: pName || '',
                diacono2: '',
                oracao: ''
              };
            }

            if (isList) {
              if (!listData.leader && pName) {
                listData.leader = formatName(pName);
              }
              if (!listData.leader) {
                const leaderName = findPerson(['Líder de Louvor', 'Música'])?.name || evData.worship_leader?.name;
                if (leaderName) {
                  listData.leader = formatName(leaderName);
                }
              } else {
                listData.leader = formatName(listData.leader);
              }
              if (!listData.singers) {
                const teamNamesFull = evData.participants?.filter((p: any) => {
                  const rn = p.role?.name?.toLowerCase() || '';
                  return rn.includes('congregacional') || rn === 'vocal' || rn.includes('equipe');
                }).map((p: any) => p.person?.name).filter(Boolean);
                if (teamNamesFull && teamNamesFull.length > 0) {
                  listData.singers = teamNamesFull.map((n: string) => n.split(' ')[0]).join(', ');
                }
              }
            } else if ((t.includes('louvor especial') || t.includes('música especial') || t.includes('mensagem musical') || t.includes('solo')) && (!pId || pId === evData.worship_leader_id)) {
              if (solo) {
                pId = solo.id;
                pName = solo.name;
              } else if (pId === evData.worship_leader_id) {
                pId = null;
                pName = null;
              }
            } else if (t.includes('louvor final')) {
              if (solo && (!pId || pId === evData.worship_leader_id)) {
                pId = solo.id;
                pName = solo.name;
              }
            }

            let finalDisplayName = pName;
            if (isList) {
              finalDisplayName = '';
            } else if (isOffering) {
              finalDisplayName = formatOfferingNames(offeringData) || pName || '';
            }

            return {
              id: i.id,
              title: i.title,
              duration_minutes: i.duration_minutes,
              order_index: i.order_index,
              person_id: (isList || isOffering) ? null : pId,
              person_name: finalDisplayName,
              notes: isList ? '' : textNotes,
              is_list: isList,
              list_data: listData,
              is_offering: isOffering,
              offering_data: offeringData,
              calculated_time: i.calculated_time
            };
          });
          const synced = syncFinalPraiseWithSpecialPraise(mapped);
          setItems(calculateLiturgyTimes(synced, litData.start_time) as LocalLiturgyItem[]);
          setLoading(false);
          return;
        }
      }

      // 3. AUTO-GENERATE IF EMPTY
      await generateTemplate(evData, litData?.id);

    } catch (err) {
      console.error("LITURGIA ERROR", JSON.stringify(err, Object.getOwnPropertyNames(err)));
      addToast({ type: 'error', title: 'Erro ao carregar dados' });
    } finally {
      setLoading(false);
    }
  }, [eventId, supabase, addToast]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const generateTemplate = async (ev: any, existingLiturgyId?: string, forcedTemplateType?: string) => {
    const title = (ev.title || '').toLowerCase();
    const date = new Date(ev.date + 'T00:00:00');
    const dayOfWeek = date.getDay();

    let isEvangelistico = forcedTemplateType === 'evangelistico' ||
      (!forcedTemplateType && (title.includes('evang') || title.includes('esperança') || title.includes('esperanca') || title.includes('semana') || title.includes('conferência') || title.includes('conferencia')));

    let isSantaCeia = forcedTemplateType === 'santaceia' ||
      (!forcedTemplateType && !isEvangelistico && (title.includes('santa ceia') || title.includes('ceia')));

    let isSabado = forcedTemplateType === 'sabado' ||
      (!forcedTemplateType && !isEvangelistico && !isSantaCeia && (title.includes('sáb') || title.includes('sabado') || dayOfWeek === 6));

    let isQuarta = forcedTemplateType === 'quarta' ||
      (!forcedTemplateType && !isEvangelistico && !isSantaCeia && (title.includes('quarta') || dayOfWeek === 3));

    let initialItems: any[] = [];

    const findPerson = (roleNames: string[]) => {
      const p = ev.participants?.find((p: any) => roleNames.some(rn => p.role?.name?.toLowerCase()?.includes(rn.toLowerCase())));
      return p ? { id: p.person_id, name: p.person?.name } : null;
    };
    const findPeopleNames = (roleNames: string[]) => {
      const pList = ev.participants?.filter((p: any) => roleNames.some(rn => p.role?.name?.toLowerCase()?.includes(rn.toLowerCase())));
      if (pList && pList.length > 0) return pList.map((p: any) => p.person?.name).join(', ');
      return null;
    };

    if (isEvangelistico) {
      initialItems = [
        { emoji: '👋', title: 'Abertura e Boas-Vindas', duration: 3, person: ev.responsible_person },
        { emoji: '🎼', title: 'Momento de Louvor', duration: 8, person: ev.worship_leader, is_list: true },
        { emoji: '🙏', title: 'Oração Inicial', duration: 5, person: null },
        { emoji: '🎁', title: 'Sorteio', duration: 5, person: null },
        { emoji: '🎼', title: 'Louvor Inicial', duration: 4, person: ev.worship_leader, is_list: true },
        { emoji: '🎤', title: 'Música Especial', duration: 5, person: findPerson(['Solo', 'Cantor', 'Cantor(a) Solo']) },
        { emoji: '📖', title: 'Pregação', duration: 30, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
        { emoji: '🎤', title: 'Música Especial (Apelo)', duration: 5, person: findPerson(['Solo', 'Cantor', 'Cantor(a) Solo']) },
        { emoji: '🙏', title: 'Oração Final', duration: 3, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
        { emoji: '🤝', title: 'Confraternização / Lanche', duration: 5, person: null },
      ];
    } else if (isSantaCeia) {
      initialItems = [
        { emoji: '📘', title: 'Abertura da Escola Sabatina', duration: 10, person: findPerson(['Sabatina']) },
        { emoji: '🎼', title: 'Hino Inicial', duration: 3, person: null },
        { emoji: '🙏', title: 'Oração de Joelhos', duration: 2, person: null },
        { emoji: '🌍', title: 'Informativo Mundial das Missões', duration: 7, person: null },
        { emoji: '📘', title: 'Estudo da Lição nas Classes', duration: 30, person: { name: 'Professores' } },
        { emoji: '💼', title: 'Pastoreio nas Classes', duration: 10, person: { name: 'Professores' } },
        { emoji: '📣', title: 'Anúncios', duration: 5, person: findPerson(['Anúncios', 'Responsável']) || ev.responsible_person },
        { emoji: '👨‍👩‍👧‍👦', title: 'Momento da Família', duration: 5, person: null },
        { emoji: '💰', title: 'Momento de Fidelidade (Dízimos e Ofertas)', duration: 10, person: findPerson(['Oferta']) },
        { emoji: '🎼', title: 'Louvores Congregacionais', duration: 10, person: ev.worship_leader, is_list: true },
        { emoji: '🙏', title: 'Oração Inicial (de joelhos)', duration: 5, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
        { emoji: '🎤', title: 'Louvor Especial (Solo)', duration: 5, person: findPerson(['Solo', 'Cantor', 'Cantor(a) Solo']) },
        { emoji: '📖', title: 'Sermão da Santa Ceia', duration: 30, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
        { emoji: '🍞', title: 'Cerimônia de Lava-Pés e Santa Ceia', duration: 25, person: ev.responsible_person },
        { emoji: '🎼', title: 'Louvor Final', duration: 5, person: findPerson(['Solo', 'Cantor', 'Cantor(a) Solo']) || ev.worship_leader },
        { emoji: '🙏', title: 'Oração Final', duration: 3, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
      ];
    } else if (isSabado) {
      initialItems = [
        { emoji: '📘', title: 'Abertura da Escola Sabatina', duration: 10, person: findPerson(['Sabatina']) },
        { emoji: '🎼', title: 'Hino Inicial', duration: 3, person: null },
        { emoji: '🙏', title: 'Oração de Joelhos', duration: 2, person: null },
        { emoji: '🌍', title: 'Informativo Mundial das Missões', duration: 7, person: null },
        { emoji: '📘', title: 'Estudo da Lição nas Classes', duration: 30, person: { name: 'Professores' } },
        { emoji: '💼', title: 'Pastoreio nas Classes', duration: 10, person: { name: 'Professores' } },
        { emoji: '🎼', title: 'Louvor Especial', duration: 5, person: null },
        { emoji: '📣', title: 'Anúncios', duration: 5, person: findPerson(['Anúncios', 'Responsável']) || ev.responsible_person },
        { emoji: '👨‍👩‍👧‍👦', title: 'Momento da Família', duration: 5, person: null },
        { emoji: '🧸', title: 'História das crianças', duration: 5, person: findPerson(['História', 'Criança']) },
        { emoji: '💰', title: 'Provai e Vede + Ofertas', duration: 10, person: findPerson(['Oferta']) },
        { emoji: '🎼', title: 'Louvores Congregacionais', duration: 10, person: ev.worship_leader, is_list: true },
        { emoji: '🎤', title: 'Mensagem Musical', duration: 5, person: findPerson(['Solo', 'Cantor', 'Cantor(a) Solo']) },
        { emoji: '🙏', title: 'Oração Inicial (de joelhos)', duration: 5, person: null },
        { emoji: '📖', title: 'Sermão', duration: 35, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
        { emoji: '🎼', title: 'Louvor Final', duration: 5, person: findPerson(['Solo', 'Cantor', 'Cantor(a) Solo']) || ev.worship_leader },
        { emoji: '🙏', title: 'Oração Final', duration: 3, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
      ];
    } else if (isQuarta) {
      initialItems = [
        { emoji: '🎼', title: 'Momento de Louvor', duration: 5, person: ev.worship_leader, is_list: true },
        { emoji: '🙏', title: 'Oração Inicial', duration: 5, person: null },
        { emoji: '🙏', title: 'Pedidos e agradecimentos', duration: 15, person: null },
        { emoji: '💰', title: 'Momento Fidelidade / Ofertas', duration: 5, person: findPerson(['Oferta']) },
        { emoji: '🎼', title: 'Louvor Inicial', duration: 4, person: ev.worship_leader, is_list: true },
        { emoji: '📖', title: 'Pregação', duration: 30, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
        { emoji: '🎼', title: 'Louvor Final', duration: 3, person: findPerson(['Solo', 'Cantor', 'Cantor(a) Solo']) || ev.worship_leader },
        { emoji: '🙏', title: 'Oração Final', duration: 3, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
      ];
    } else {
      // Domingo ou Padrão
      initialItems = [
        { emoji: '👋', title: 'Abertura e Boas-Vindas', duration: 3, person: ev.responsible_person },
        { emoji: '🎼', title: 'Momento de Louvor', duration: 8, person: ev.worship_leader, is_list: true },
        { emoji: '🙏', title: 'Oração Inicial', duration: 5, person: null },
        { emoji: '💰', title: 'Momento Fidelidade / Ofertas', duration: 5, person: findPerson(['Oferta']) },
        { emoji: '🎼', title: 'Louvor Inicial', duration: 4, person: ev.worship_leader, is_list: true },
        { emoji: '🎤', title: 'Música Especial', duration: 5, person: findPerson(['Solo', 'Cantor', 'Cantor(a) Solo']) },
        { emoji: '📖', title: 'Pregação', duration: 30, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
        { emoji: '🎼', title: 'Louvor Final', duration: 4, person: findPerson(['Solo', 'Cantor', 'Cantor(a) Solo']) || ev.worship_leader },
        { emoji: '🙏', title: 'Oração Final', duration: 3, person: findPerson(['Pregador', 'Sermão', 'Pregação']) || ev.preacher },
      ];
    }

    // Inject Sub-events (e.g. Batismo, Comissão)
    if (ev.sub_events && ev.sub_events.length > 0) {
      ev.sub_events.forEach((se: any) => {
        const typeName = se.event_types?.name?.toLowerCase() || '';
        const person = se.responsible_person || (se.ministries ? { name: se.ministries.name } : null);

        if (typeName.includes('batismo')) {
          // Votos Batismais before Louvores Congregacionais
          const louvorCongIndex = initialItems.findIndex(i => i.title.toLowerCase().includes('louvores congregacionais') || i.title.toLowerCase().includes('louvor inicial'));
          const insertVotosIdx = louvorCongIndex !== -1 ? louvorCongIndex : 0;
          initialItems.splice(insertVotosIdx, 0, {
            emoji: '💧',
            title: `Votos Batismais: ${se.title}`,
            duration: 5,
            person
          });

          // Batismo after Sermão / Pregação, before next Louvor Especial
          const sermaoIndex = initialItems.findIndex(i => i.title.toLowerCase().includes('sermão') || i.title.toLowerCase().includes('pregação'));
          let insertBatismoIdx = initialItems.length;

          if (sermaoIndex !== -1) {
            insertBatismoIdx = sermaoIndex + 1; // Immediately after sermão
          } else {
            // Fallback: before Oração Final
            const finalPrayerIndex = initialItems.findIndex(i => i.title.toLowerCase().includes('oração final'));
            if (finalPrayerIndex !== -1) insertBatismoIdx = finalPrayerIndex;
          }

          initialItems.splice(insertBatismoIdx, 0, {
            emoji: '💧',
            title: `Cerimônia de Batismo: ${se.title}`,
            duration: 10,
            person
          });

        } else {
          // Other sub-events (Comissão, Ensaio, etc) go before Oração Final
          const finalPrayerIndex = initialItems.findIndex(i => i.title.toLowerCase().includes('oração final'));
          const insertIndex = finalPrayerIndex !== -1 ? finalPrayerIndex : initialItems.length;

          let emoji = '📅';
          if (typeName.includes('comissão')) emoji = '📋';
          if (typeName.includes('ensaio')) emoji = '🎵';

          initialItems.splice(insertIndex, 0, {
            emoji,
            title: `${se.event_types?.name || 'Evento'}: ${se.title}`,
            duration: 10,
            person
          });
        }
      });
    }

    // Inject extra roles (e.g. Batismo added via "Função Extra")
    const batismoParticipants = ev.participants?.filter((p: any) => p.role?.name?.toLowerCase().includes('batismo')) || [];
    batismoParticipants.forEach((bp: any) => {
      // Avoid duplicates if they already created a sub-event and a role
      const nameToCheck = bp.person?.name || 'Candidato';
      const exists = initialItems.some(i => i.title.includes(nameToCheck) && i.title.includes('Batismo'));
      if (exists) return;

      const louvorCongIndex = initialItems.findIndex(i => i.title.toLowerCase().includes('louvores congregacionais') || i.title.toLowerCase().includes('louvor inicial'));
      const insertVotosIdx = louvorCongIndex !== -1 ? louvorCongIndex : 0;
      initialItems.splice(insertVotosIdx, 0, {
        emoji: '💧',
        title: `Votos Batismais: ${nameToCheck}`,
        duration: 5,
        person: { id: bp.person_id, name: bp.person?.name }
      });

      const sermaoIndex = initialItems.findIndex(i => i.title.toLowerCase().includes('sermão') || i.title.toLowerCase().includes('pregação'));
      let insertBatismoIdx = initialItems.length;

      if (sermaoIndex !== -1) {
        insertBatismoIdx = sermaoIndex + 1;
      } else {
        const finalPrayerIndex = initialItems.findIndex(i => i.title.toLowerCase().includes('oração final'));
        if (finalPrayerIndex !== -1) insertBatismoIdx = finalPrayerIndex;
      }

      initialItems.splice(insertBatismoIdx, 0, {
        emoji: '💧',
        title: `Cerimônia de Batismo: ${nameToCheck}`,
        duration: 10,
        person: { id: bp.person_id, name: bp.person?.name }
      });
    });

    // Inject needs (e.g. Batismo added via "Necessidades do evento")
    const hasBatismoNeed = ev.event_needs?.some((n: any) => n.need_type?.name?.toLowerCase().includes('batismo'));
    if (hasBatismoNeed) {
      // Avoid duplicates if already injected via sub-event or participant
      const exists = initialItems.some(i => i.title.includes('Batismo'));
      if (!exists) {
        const louvorCongIndex = initialItems.findIndex(i => i.title.toLowerCase().includes('louvores congregacionais') || i.title.toLowerCase().includes('louvor inicial'));
        const insertVotosIdx = louvorCongIndex !== -1 ? louvorCongIndex : 0;
        initialItems.splice(insertVotosIdx, 0, {
          emoji: '💧',
          title: `Votos Batismais: Candidato(s)`,
          duration: 5,
          person: null
        });

        const sermaoIndex = initialItems.findIndex(i => i.title.toLowerCase().includes('sermão') || i.title.toLowerCase().includes('pregação'));
        let insertBatismoIdx = initialItems.length;

        if (sermaoIndex !== -1) {
          insertBatismoIdx = sermaoIndex + 1;
        } else {
          const finalPrayerIndex = initialItems.findIndex(i => i.title.toLowerCase().includes('oração final'));
          if (finalPrayerIndex !== -1) insertBatismoIdx = finalPrayerIndex;
        }

        initialItems.splice(insertBatismoIdx, 0, {
          emoji: '💧',
          title: `Cerimônia de Batismo`,
          duration: 10,
          person: null
        });
      }
    }

    let lid = existingLiturgyId;
    if (!lid) {
      try {
        const newLit = await createLiturgyAdmin(eventId as string, ev.start_time);
        lid = newLit.id;
        setLiturgyId(lid || null);
      } catch (litErr) {
        throw litErr;
      }
    }

    const newItems: LocalLiturgyItem[] = initialItems.map((item, idx) => {
      const isList = Boolean(item.is_list);

      let listData = { leader: '', singers: '', songs: ['', ''] };
      if (isList) {
        const leaderNameFull = findPeopleNames(['Líder de Louvor', 'Música']) || ev.worship_leader?.name;
        const leaderName = leaderNameFull ? formatName(leaderNameFull) : '';

        const teamNamesFull = ev.participants?.filter((p: any) => {
          const rn = p.role?.name?.toLowerCase() || '';
          return rn.includes('congregacional') || rn === 'vocal' || rn.includes('equipe');
        }).map((p: any) => p.person?.name).filter(Boolean);

        const teamNames = teamNamesFull?.length > 0 ? teamNamesFull.map((n: string) => n.split(' ')[0]).join(', ') : '';

        listData = {
          leader: leaderName,
          singers: teamNames,
          songs: ['', '']
        };
      }

      const isOffering = isOfferingItem(item.title);
      let offeringData = { diacono1: '', diacono2: '', oracao: '' };
      if (isOffering) {
        offeringData = {
          diacono1: item.person?.name || '',
          diacono2: '',
          oracao: ''
        };
      }

      return {
        title: item.title,
        duration_minutes: item.duration,
        order_index: idx + 1,
        person_id: (isList || isOffering) ? null : (item.person?.id || null),
        person_name: isList ? '' : (isOffering ? formatOfferingNames(offeringData) : (item.person?.name || '')),
        emoji: item.emoji,
        notes: '',
        is_list: isList,
        list_data: listData,
        is_offering: isOffering,
        offering_data: offeringData
      };
    });

    const synced = syncFinalPraiseWithSpecialPraise(newItems);
    const calculated = calculateLiturgyTimes(synced, ev.start_time) as LocalLiturgyItem[];
    setItems(calculated);

    // Save to DB silently
    saveToDb(lid!, calculated);
  };

  const saveToDb = async (lid: string, currentItems: LocalLiturgyItem[]) => {
    // Insert new
    const toInsert = currentItems.map(i => {
      let finalNotes = i.notes || null;
      if (i.is_list && i.list_data) {
        const validSongs = i.list_data.songs.filter(s => s.trim());
        const leader = (i.list_data.leader || '').trim();
        const singers = (i.list_data.singers || '').trim();
        if (validSongs.length > 0 || leader || singers) {
          finalNotes = JSON.stringify({
            leader,
            singers,
            combined_singers: formatPraiseTeam(leader, singers),
            songs: validSongs
          });
        }
      } else if ((i.is_offering || isOfferingItem(i.title)) && i.offering_data) {
        finalNotes = JSON.stringify({
          type: 'offering',
          diacono1: (i.offering_data.diacono1 || '').trim(),
          diacono2: (i.offering_data.diacono2 || '').trim(),
          oracao: (i.offering_data.oracao || '').trim(),
          obs: (i.notes || '').trim()
        });
      }
      return {
        liturgy_id: lid,
        title: i.title,
        duration_minutes: i.duration_minutes,
        order_index: i.order_index,
        responsible_person_id: i.person_id || null,
        calculated_time: i.calculated_time,
        notes: finalNotes
      };
    });

    try {
      await saveLiturgyItemsAdmin(lid, toInsert);
    } catch (err) {
      console.error('Error auto-saving liturgy items:', err);
    }
  };

  const handleToggleListMode = (index: number) => {
    const newItems = [...items];
    const current = newItems[index];
    const nextIsList = !current.is_list;
    let initialSongs = current.list_data?.songs?.length ? current.list_data.songs : ['', ''];
    if (nextIsList && current.notes?.trim() && (!current.list_data?.songs || !current.list_data.songs.some(s => s.trim()))) {
      initialSongs = [current.notes.trim()];
    }
    if (nextIsList && isFinalPraise(current.title) && initialSongs.length > 1) {
      initialSongs = [initialSongs[0] || ''];
    }
    newItems[index] = {
      ...current,
      is_list: nextIsList,
      notes: nextIsList ? '' : current.notes,
      list_data: nextIsList
        ? { leader: current.list_data?.leader || current.person_name || '', singers: current.list_data?.singers || '', songs: initialSongs }
        : current.list_data
    };
    setItems(newItems);
  };

  const handleApplyTemplate = async (templateKey: string) => {
    if (items.length > 0) {
      if (!confirm('Deseja carregar este modelo? A lista de itens atual deste culto será substituída pelos itens do modelo selecionado.')) {
        return;
      }
    }
    await generateTemplate(event, liturgyId || undefined, templateKey);
    addToast({ type: 'success', title: 'Modelo aplicado com sucesso!' });
  };

  const handleUpdateItem = (index: number, field: keyof LocalLiturgyItem, value: any, extraPersonName?: string) => {
    const newItems = [...items];
    newItems[index] = { ...newItems[index], [field]: value };

    // Auto toggle list mode based on title only if it's explicitly congregational praise
    if (field === 'title') {
      const t = (value || '').toLowerCase();
      if (isCongregationalPraise(t)) {
        newItems[index].is_list = true;
        if (!newItems[index].list_data || !newItems[index].list_data?.songs?.length) {
          newItems[index].list_data = { singers: '', songs: ['', ''] };
        }
      } else if (isOfferingItem(t)) {
        newItems[index].is_offering = true;
        if (!newItems[index].offering_data) {
          newItems[index].offering_data = { diacono1: '', diacono2: '', oracao: '' };
        }
      }
    }

    if (extraPersonName !== undefined) {
      newItems[index].person_name = extraPersonName;
    }
    const calculated = calculateLiturgyTimes(newItems, event.start_time) as LocalLiturgyItem[];
    setItems(calculated);
  };

  const handleUpdateListLeader = (itemIndex: number, value: string) => {
    const newItems = [...items];
    const data = newItems[itemIndex].list_data || { leader: '', singers: '', songs: [] };
    newItems[itemIndex].list_data = { ...data, leader: value };
    setItems(newItems);
  };

  const handleUpdateListSingers = (itemIndex: number, value: string) => {
    const newItems = [...items];
    const data = newItems[itemIndex].list_data || { leader: '', singers: '', songs: [] };
    newItems[itemIndex].list_data = { ...data, singers: value };
    setItems(newItems);
  };

  const handleUpdateListSong = (itemIndex: number, songIndex: number, value: string) => {
    const newItems = [...items];
    const data = newItems[itemIndex].list_data || { singers: '', songs: [] };
    const newSongs = [...data.songs];
    newSongs[songIndex] = value;
    newItems[itemIndex].list_data = { ...data, songs: newSongs };
    setItems(newItems);
  };

  const handleAddListSong = (itemIndex: number) => {
    const newItems = [...items];
    const data = newItems[itemIndex].list_data || { singers: '', songs: [] };
    newItems[itemIndex].list_data = { ...data, songs: [...data.songs, ''] };
    setItems(newItems);
  };

  const handleRemoveListSong = (itemIndex: number, songIndex: number) => {
    const newItems = [...items];
    const data = newItems[itemIndex].list_data || { singers: '', songs: [] };
    const newSongs = [...data.songs];
    newSongs.splice(songIndex, 1);
    newItems[itemIndex].list_data = { ...data, songs: newSongs };
    setItems(newItems);
  };

  const moveItem = (index: number, direction: 'up' | 'down') => {
    if (direction === 'up' && index === 0) return;
    if (direction === 'down' && index === items.length - 1) return;

    const newItems = [...items];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;

    const temp = newItems[index];
    newItems[index] = newItems[targetIndex];
    newItems[targetIndex] = temp;

    // update order_index
    newItems.forEach((item, idx) => item.order_index = idx + 1);

    const calculated = calculateLiturgyTimes(newItems, event.start_time) as LocalLiturgyItem[];
    setItems(calculated);
  };

  const addItem = (index: number) => {
    const newItems = [...items];
    newItems.splice(index + 1, 0, {
      title: 'Novo Item',
      duration_minutes: 5,
      order_index: 0,
      notes: ''
    });
    const calculated = calculateLiturgyTimes(newItems, event.start_time) as LocalLiturgyItem[];
    setItems(calculated);
  };

  const removeItem = (index: number) => {
    const newItems = [...items];
    const removedItem = newItems[index];
    newItems.splice(index, 1);
    let updated = newItems;
    if (isSpecialPraiseItem(removedItem.title)) {
      updated = syncFinalPraiseWithSpecialPraise(updated);
    }
    const calculated = calculateLiturgyTimes(updated, event.start_time) as LocalLiturgyItem[];
    setItems(calculated);
  };

  const handleSetNoOne = (index: number, noOne: boolean) => {
    const newItems = [...items];
    const item = newItems[index];
    if (item.is_list) {
      const data = item.list_data || { leader: '', singers: '', songs: [] };
      newItems[index] = {
        ...item,
        list_data: { ...data, leader: noOne ? 'Não haverá' : '', singers: '' }
      };
    } else if (item.is_offering || isOfferingItem(item.title)) {
      newItems[index] = {
        ...item,
        person_id: null,
        person_name: noOne ? 'Não haverá' : '',
        offering_data: noOne ? { diacono1: 'Não haverá', diacono2: '', oracao: '' } : { diacono1: '', diacono2: '', oracao: '' }
      };
    } else {
      newItems[index] = {
        ...item,
        person_id: null,
        person_name: noOne ? 'Não haverá' : ''
      };
    }
    let updated = newItems;
    if (isSpecialPraiseItem(item.title)) {
      updated = syncFinalPraiseWithSpecialPraise(updated);
    }
    const calculated = calculateLiturgyTimes(updated, event.start_time) as LocalLiturgyItem[];
    setItems(calculated);
  };

  const handleUpdateOffering = (index: number, field: 'diacono1' | 'diacono2' | 'oracao', value: string) => {
    const newItems = [...items];
    const item = newItems[index];
    const off = { ...(item.offering_data || { diacono1: '', diacono2: '', oracao: '' }), [field]: value };
    newItems[index] = {
      ...item,
      offering_data: off,
      person_name: formatOfferingNames(off)
    };
    setItems(newItems);
  };

  const handleSave = async () => {
    if (!liturgyId) return;
    setSaving(true);
    try {
      await saveToDb(liturgyId, items);
      addToast({ type: 'success', title: 'Liturgia salva com sucesso!' });
    } catch (e) {
      addToast({ type: 'error', title: 'Erro ao salvar' });
    } finally {
      setSaving(false);
    }
  };

  const copyToWhatsApp = () => {
    const header = `*Liturgia do Culto de ${event.title} – ${formatDateShort(event.date)}*\n`;
    const soundPersonName = event.sound_person?.name
      ? formatName(event.sound_person.name)
      : (event.participants?.find((p: any) => p.role?.name?.toLowerCase().includes('sonoplasta'))?.person?.name
        ? formatName(event.participants.find((p: any) => p.role?.name?.toLowerCase().includes('sonoplasta')).person.name)
        : '');
    const sound = soundPersonName ? `🖥️ Sonoplastia: ${soundPersonName}\n\n` : `🖥️ Sonoplastia: ---\n\n`;

    const body = items.map(item => {
      // Determine emoji fallback based on text
      let emoji = item.emoji;
      if (!emoji) {
        const titleLower = (item.title || '').toLowerCase();
        if (titleLower.includes('oração') || titleLower.includes('orar')) emoji = '🙏';
        else if (titleLower.includes('sorteio')) emoji = '🎁';
        else if (titleLower.includes('confraternização') || titleLower.includes('lanche')) emoji = '🤝';
        else if (titleLower.includes('abertura') || titleLower.includes('boas-vindas') || titleLower.includes('boas vindas')) emoji = '👋';
        else if (titleLower.includes('louvor') || titleLower.includes('hino') || titleLower.includes('música') || titleLower.includes('cantar')) emoji = '🎼';
        else if (titleLower.includes('sermão') || titleLower.includes('pregação') || titleLower.includes('mensagem')) emoji = '📖';
        else if (titleLower.includes('oferta') || titleLower.includes('dízimo') || titleLower.includes('fidelidade')) emoji = '💰';
        else if (titleLower.includes('anúncio')) emoji = '📣';
        else if (titleLower.includes('história') || titleLower.includes('criança')) emoji = '🧸';
        else if (titleLower.includes('ceia') || titleLower.includes('lava-pés')) emoji = '🍞';
        else if (titleLower.includes('batismo')) emoji = '💧';
        else emoji = '🔸';
      }

      const formattedPerson = item.person_name ? formatName(item.person_name) : '';
      let personStr = formattedPerson ? ` (${formattedPerson})` : '';

      let notesStr = '';
      if ((item.is_offering || isOfferingItem(item.title)) && item.offering_data) {
        const offText = formatOfferingNames(item.offering_data);
        if (offText) {
          personStr = ` (${offText})`;
        }
        if (item.notes && item.notes.trim()) {
          notesStr = `\n▪️ ${item.notes.replace(/\n/g, '\n▪️ ')}`;
        }
      } else if (item.is_list && item.list_data) {
        const teamDesc = formatPraiseTeam(item.list_data.leader, item.list_data.singers);
        if (teamDesc) {
          personStr = ` (${teamDesc})`;
        }
        const validSongs = item.list_data.songs.filter(s => s.trim());
        if (validSongs.length > 0) {
          notesStr = '\n' + validSongs.map(song => {
            const prefix = song.toLowerCase().includes('hino') ? '*Hino:' : '*Hino:';
            // If they already typed "Hino:", don't duplicate it. But they wanted exact formatting.
            const displaySong = song.toLowerCase().startsWith('hino') ? song : `*Hino: ${song}`;
            return `▪️ ${displaySong}`;
          }).join('\n');
        }
      } else if (item.notes) {
        notesStr = `\n▪️ ${item.notes.replace(/\n/g, '\n▪️ ')}`;
      }

      return `${emoji} ${formatTime(item.calculated_time)} – ${item.title}${personStr}${notesStr}`;
    }).join('\n');

    const text = header + sound + body;
    navigator.clipboard.writeText(text);
    setCopied(true);
    addToast({ type: 'success', title: 'Copiado para a área de transferência!' });
    setTimeout(() => setCopied(false), 3000);
  };

  const handleDownloadImage = async () => {
    // Salva automaticamente as alterações no banco para garantir que nada se perca ao baixar a imagem
    if (liturgyId) {
      saveToDb(liturgyId, items);
    }
    setIsGeneratingImage(true);
    setTimeout(async () => {
      const el = document.getElementById('liturgia-print-view');
      if (el) {
        try {
          const canvas = await html2canvas(el, { scale: 2, backgroundColor: '#ffffff', logging: false, useCORS: true });
          const image = canvas.toDataURL('image/png', 1.0);
          const link = document.createElement('a');
          link.download = `Liturgia_${event?.title || 'Culto'}_${formatDateShort(event?.date || new Date()).replace(/\//g, '-')}.png`;
          link.href = image;
          link.click();
        } catch (err) {
          console.error('Error generating image', err);
          addToast({ type: 'error', title: 'Erro ao gerar imagem' });
        }
      }
      setIsGeneratingImage(false);
    }, 200);
  };

  if (loading || !event) {
    return (
      <div className="loading-page">
        <div className="flex justify-center p-8"><div className="spinner">Carregando...</div></div>
      </div>
    );
  }


  const isTwoColumns = items.length > 10;

  return (
    <>
      <Header title="Gerador de Liturgia" onBack={() => router.back()} onMenuToggle={() => { }}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button className="btn btn-outline btn-sm" onClick={handleSave} disabled={saving} title="Salvar Liturgia">
            {saving ? 'Salvando...' : '💾'}
            <span className="hide-on-mobile"> Salvar</span>
          </button>
          <button className={`btn btn-${copied ? 'success' : 'primary'} btn-sm`} onClick={copyToWhatsApp} title="Copiar para WhatsApp">
            {copied ? '✅' : '📱'}
            <span className="hide-on-mobile"> {copied ? 'Copiado!' : 'Copiar WhatsApp'}</span>
          </button>
          <button className="btn btn-secondary btn-sm" onClick={handleDownloadImage} disabled={isGeneratingImage} title="Gerar Imagem para WhatsApp">
            📸
            <span className="hide-on-mobile"> {isGeneratingImage ? 'Gerando...' : 'Imagem WhatsApp'}</span>
          </button>
        </div>
      </Header>

      <div className="app-content" style={{ maxWidth: '1050px', margin: '0 auto', width: '100%', paddingBottom: '100px' }}>
        <div className="card mb-4" style={{ backgroundColor: 'var(--primary)', color: 'white' }}>
          <h2 style={{ fontSize: '1.2rem', margin: '0 0 var(--space-2) 0' }}>{event.title}</h2>
          <p style={{ margin: 0, opacity: 0.9 }}>{formatDateShort(event.date)} • {formatTime(event.start_time)}</p>
        </div>

        {/* Seletor Rápido de Modelos */}
        <div className="card mb-4" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700, fontSize: '0.85rem', color: '#475569' }}>📋 Carregar Modelo:</span>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.8rem', padding: '4px 10px', backgroundColor: '#ffffff' }}
                onClick={() => handleApplyTemplate('evangelistico')}
                title="Modelo de Culto Evangelístico (sem ofertas, com sorteio e louvores pontuais)"
              >
                ✨ Culto Evangelístico
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.8rem', padding: '4px 10px', backgroundColor: '#ffffff' }}
                onClick={() => handleApplyTemplate('santaceia')}
                title="Modelo de Santa Ceia no Sábado (lava-pés, fidelidade e solo)"
              >
                🍞 Santa Ceia (Sábado)
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.8rem', padding: '4px 10px', backgroundColor: '#ffffff' }}
                onClick={() => handleApplyTemplate('sabado')}
                title="Culto tradicional de Sábado de manhã"
              >
                ⛪ Sábado Normal
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.8rem', padding: '4px 10px', backgroundColor: '#ffffff' }}
                onClick={() => handleApplyTemplate('quarta')}
                title="Culto de Oração de Quarta-feira"
              >
                🙏 Quarta-feira
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ fontSize: '0.8rem', padding: '4px 10px', backgroundColor: '#ffffff' }}
                onClick={() => handleApplyTemplate('domingo')}
                title="Culto de Domingo à noite normal"
              >
                🕊️ Domingo Normal
              </button>
            </div>
          </div>
        </div>

        <div className="liturgy-builder" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {items.map((item, idx) => {
            const isSaturday = isSaturdayEvent(event?.date, event?.title);
            const isOffering = item.is_offering || isOfferingItem(item.title);
            const isPending = isItemPending(item, isSaturday);
            const isNone = isNoOne(item);
            const isMusical = isMusicalItem(item.title);

            return (
              <div 
                key={idx} 
                className="card" 
                style={{ 
                  display: 'flex', 
                  gap: 'var(--space-3)', 
                  alignItems: 'flex-start', 
                  padding: 'var(--space-3)',
                  borderRadius: 'var(--radius-lg, 12px)',
                  transition: 'all 0.2s ease',
                  ...(isPending ? {
                    border: '2px solid var(--danger, #ef4444)',
                    backgroundColor: 'rgba(239, 68, 68, 0.04)',
                    boxShadow: '0 0 10px rgba(239, 68, 68, 0.12)',
                  } : isNone ? {
                    border: '1px dashed #cbd5e1',
                    backgroundColor: '#f8fafc',
                    opacity: 0.88,
                  } : {
                    border: '1px solid var(--border)',
                    backgroundColor: 'var(--surface)',
                  })
                }}
              >
                
                {/* Reordenar */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                  <button 
                    className="btn btn-ghost" 
                    style={{ padding: '4px', height: 'auto', minHeight: 'auto', opacity: idx === 0 ? 0.3 : 1 }}
                    onClick={() => moveItem(idx, 'up')}
                    disabled={idx === 0}
                  >
                    ⬆️
                  </button>
                  <div style={{ fontSize: '0.8rem', color: isPending ? 'var(--danger-dark, #b91c1c)' : 'var(--text-tertiary)', fontWeight: 700 }}>{idx + 1}</div>
                  <button 
                    className="btn btn-ghost" 
                    style={{ padding: '4px', height: 'auto', minHeight: 'auto', opacity: idx === items.length - 1 ? 0.3 : 1 }}
                    onClick={() => moveItem(idx, 'down')}
                    disabled={idx === items.length - 1}
                  >
                    ⬇️
                  </button>
                </div>

                {/* Horário */}
                <div style={{ width: '60px', fontWeight: 700, color: isPending ? 'var(--danger, #ef4444)' : 'var(--primary)', paddingTop: '8px', fontSize: '1.1rem' }}>
                  {formatTime(item.calculated_time)}
                </div>

                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  {/* Linha de Título, Duração e Status */}
                  <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
                    <input 
                      type="text" 
                      className="form-input" 
                      value={item.title} 
                      onChange={(e) => handleUpdateItem(idx, 'title', e.target.value)}
                      placeholder="Título do Item"
                      style={{ 
                        fontWeight: 600, 
                        flex: 1, 
                        minWidth: '180px',
                        ...(isPending ? { borderColor: 'var(--danger-light, #fca5a5)' } : {})
                      }}
                    />
                    
                    <div style={{ width: '85px', flexShrink: 0, display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <input 
                        type="number" 
                        className="form-input" 
                        value={item.duration_minutes || ''} 
                        onChange={(e) => handleUpdateItem(idx, 'duration_minutes', parseInt(e.target.value) || 0)}
                        min="1"
                        style={{ paddingRight: '4px', textAlign: 'center' }}
                      />
                      <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>min</span>
                    </div>

                    {/* Badge e Ação de Pendente / Não haverá */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                      {isPending ? (
                        <>
                          <span style={{ 
                            display: 'inline-flex', 
                            alignItems: 'center', 
                            gap: '4px', 
                            padding: '3px 8px', 
                            borderRadius: '6px', 
                            fontSize: '0.75rem', 
                            fontWeight: 700, 
                            backgroundColor: '#fee2e2', 
                            color: '#b91c1c', 
                            border: '1px solid #f87171' 
                          }}>
                            ⚠️ Pendente
                          </span>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            style={{ fontSize: '0.72rem', padding: '3px 8px', color: '#64748b', borderColor: '#cbd5e1', height: 'auto', minHeight: 'auto', whiteSpace: 'nowrap' }}
                            onClick={() => handleSetNoOne(idx, true)}
                            title="Definir que ninguém fará este item (tirar o vermelho)"
                          >
                            🚫 Não haverá
                          </button>
                        </>
                      ) : isNone ? (
                        <>
                          <span style={{ 
                            display: 'inline-flex', 
                            alignItems: 'center', 
                            gap: '4px', 
                            padding: '3px 8px', 
                            borderRadius: '6px', 
                            fontSize: '0.75rem', 
                            fontWeight: 600, 
                            backgroundColor: '#f1f5f9', 
                            color: '#475569', 
                            border: '1px dashed #cbd5e1' 
                          }}>
                            ⚪ Não haverá
                          </span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ fontSize: '0.72rem', padding: '3px 8px', color: 'var(--primary)', height: 'auto', minHeight: 'auto', whiteSpace: 'nowrap' }}
                            onClick={() => handleSetNoOne(idx, false)}
                            title="Desfazer e escolher um responsável"
                          >
                            ↩️ Desfazer
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>

                  {/* Alternador de Modo: APENAS PARA ITENS DE LOUVOR/MÚSICA (não para ofertas) */}
                  {(isMusical || item.is_list) && !isOffering && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '2px 0' }}>
                      <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                        {item.is_list ? '🎤 Modo: Equipe de Louvor (Lista de Hinos)' : '👤 Modo: Cantor(a) Individual'}
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ fontSize: '0.72rem', padding: '2px 6px', color: 'var(--primary)', height: 'auto', minHeight: 'auto' }}
                        onClick={() => handleToggleListMode(idx)}
                        title="Alternar entre modo Cantor Individual ou Lista de Hinos"
                      >
                        {item.is_list ? '👤 Mudar para Cantor Individual' : '🎤 Mudar para Lista de Hinos'}
                      </button>
                    </div>
                  )}

                  {/* BLOCO DE OFERTAS DEDICADO (Sábado vs Outros Dias) */}
                  {isOffering && !item.is_list ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px', backgroundColor: 'var(--background-secondary)', borderRadius: 'var(--radius-md)', border: isPending ? '1px solid var(--danger-light, #fca5a5)' : '1px solid var(--border)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                        <label style={{ fontSize: '0.82rem', fontWeight: 700, color: isPending ? 'var(--danger-dark, #b91c1c)' : 'var(--text)' }}>
                          💰 {isSaturday ? 'Escala de Ofertas do Sábado (2 Diáconos + Oração)' : 'Escala de Ofertas (1 ou 2 Diáconos + Oração)'}
                        </label>
                        {item.id && (
                          <button
                            type="button"
                            className="btn btn-success btn-sm"
                            style={{ padding: '3px 10px', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px', borderRadius: '6px' }}
                            title="Copiar Link de Convite exclusivo para enviar aos responsáveis pelas ofertas"
                            onClick={async (e) => {
                              e.stopPropagation();
                              const link = `${window.location.origin}/convite/liturgia/${item.id}`;
                              await navigator.clipboard.writeText(link);
                              setCopiedId(item.id || null);
                              addToast({ type: 'success', title: 'Link de convite copiado!' });
                              setTimeout(() => setCopiedId(null), 3000);
                            }}
                          >
                            {copiedId === item.id ? '✅ Link Copiado!' : '🔗 Copiar Link'}
                          </button>
                        )}
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
                        <div>
                          <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: '3px' }}>
                            {isSaturday ? 'Diácono 1 (Recolhe ofertas):' : 'Diácono 1 / Responsável:'}
                          </label>
                          <input
                            type="text"
                            list="church-members-list"
                            className="form-input form-input-sm"
                            placeholder={isSaturday ? 'Nome do Diácono 1...' : 'Quem vai recolher (Diácono 1)...'}
                            value={item.offering_data?.diacono1 || ''}
                            onChange={(e) => handleUpdateOffering(idx, 'diacono1', e.target.value)}
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: '3px' }}>
                            {isSaturday ? 'Diácono 2 (Recolhe ofertas):' : 'Diácono 2 (opcional):'}
                          </label>
                          <input
                            type="text"
                            list="church-members-list"
                            className="form-input form-input-sm"
                            placeholder={isSaturday ? 'Nome do Diácono 2...' : 'Segundo diácono (opcional)...'}
                            value={item.offering_data?.diacono2 || ''}
                            onChange={(e) => handleUpdateOffering(idx, 'diacono2', e.target.value)}
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: '3px' }}>
                            Oração das Ofertas (opcional):
                          </label>
                          <input
                            type="text"
                            list="church-members-list"
                            className="form-input form-input-sm"
                            placeholder="Quem vai orar..."
                            value={item.offering_data?.oracao || ''}
                            onChange={(e) => handleUpdateOffering(idx, 'oracao', e.target.value)}
                          />
                        </div>
                      </div>
                    </div>
                  ) : !item.is_list ? (
                    <div style={{ display: 'flex', gap: 'var(--space-2)', flexDirection: 'column' }}>
                      <div style={{ flex: 1 }}>
                        <label style={{ fontSize: '0.8rem', fontWeight: 600, color: isPending ? 'var(--danger-dark, #b91c1c)' : 'var(--text-secondary)', marginBottom: '4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                          <span>
                            {isPending 
                              ? (isMusical ? '⚠️ Escolha o Cantor(a) / Grupo:' : '⚠️ Escolha o Responsável:') 
                              : (isMusical ? 'Cantor(a) / Responsável' : 'Responsável (Opcional)')}
                          </span>
                          {item.id && (
                            <button
                              type="button"
                              className="btn btn-success btn-sm"
                              style={{ padding: '3px 10px', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px', borderRadius: '6px' }}
                              title="Copiar Link de Convite exclusivo para enviar à pessoa"
                              onClick={async (e) => {
                                e.stopPropagation();
                                const link = `${window.location.origin}/convite/liturgia/${item.id}`;
                                await navigator.clipboard.writeText(link);
                                setCopiedId(item.id || null);
                                addToast({ type: 'success', title: 'Link de convite copiado!' });
                                setTimeout(() => setCopiedId(null), 3000);
                              }}
                            >
                              {copiedId === item.id ? '✅ Link Copiado!' : '🔗 Copiar Link'}
                            </button>
                          )}
                        </label>
                        <div className="liturgy-item-person">
                          <PersonSelect 
                            value={item.person_id || ''} 
                            onChange={(val, person) => handleUpdateItem(idx, 'person_id', val, person?.name || '')}
                            placeholder={item.person_name ? item.person_name : (isNone ? 'Não haverá responsável' : (isMusical ? 'Buscar cantor(a)...' : 'Buscar pessoa...'))}
                          />
                        </div>
                        {!item.person_id && item.person_name && !isNone && (
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '4px', background: 'var(--bg-secondary, #f8fafc)', padding: '3px 8px', borderRadius: '4px' }}>
                            <span>Definido como: <strong style={{ color: 'var(--text)' }}>{item.person_name}</strong></span>
                            <button 
                              type="button" 
                              className="btn btn-ghost btn-sm" 
                              style={{ fontSize: '0.72rem', padding: '1px 6px', color: 'var(--text-danger)', height: 'auto', minHeight: 'auto' }}
                              onClick={() => handleUpdateItem(idx, 'person_name', '')}
                              title="Limpar e buscar uma pessoa da igreja"
                            >
                              ✖ Limpar
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : null}
                  
                  {item.is_list ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px', backgroundColor: 'var(--background-secondary)', borderRadius: 'var(--radius-md)', border: isPending ? '1px solid var(--danger-light, #fca5a5)' : '1px solid var(--border)' }}>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px', marginBottom: '6px' }}>
                        <span style={{ fontSize: '0.82rem', fontWeight: 700, color: isPending ? 'var(--danger-dark, #b91c1c)' : 'var(--text)' }}>
                          {isFinalPraise(item.title) ? '🎼 Louvor Final (Responsável + Cantores):' : '🎼 Louvor Congregacional (Responsável + Cantores):'}
                        </span>
                        {item.id && (
                          <button
                            type="button"
                            className="btn btn-success btn-sm"
                            style={{ padding: '3px 10px', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px', borderRadius: '6px' }}
                            title="Copiar Link de Convite exclusivo para enviar à equipe"
                            onClick={async (e) => {
                              e.stopPropagation();
                              const link = `${window.location.origin}/convite/liturgia/${item.id}`;
                              await navigator.clipboard.writeText(link);
                              setCopiedId(item.id || null);
                              addToast({ type: 'success', title: 'Link de convite copiado!' });
                              setTimeout(() => setCopiedId(null), 3000);
                            }}
                          >
                            {copiedId === item.id ? '✅ Link Copiado!' : '🔗 Copiar Link'}
                          </button>
                        )}
                      </div>

                      {/* Grid com Responsável e Cantores separados */}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '8px', marginBottom: '8px' }}>
                        <div>
                          <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: '3px' }}>
                            👤 Responsável pelo Louvor:
                          </label>
                          <input 
                            type="text" 
                            list="church-members-list"
                            className="form-input form-input-sm" 
                            placeholder="Ex: Maria Eduarda" 
                            value={item.list_data?.leader || ''} 
                            onChange={e => handleUpdateListLeader(idx, e.target.value)}
                            style={{ fontSize: '0.88rem', fontWeight: 500 }}
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: '3px' }}>
                            🎤 Cantores (Equipe que vai puxar junto):
                          </label>
                          <input 
                            type="text" 
                            list="church-members-list"
                            className="form-input form-input-sm" 
                            placeholder="Ex: Lucas, Ana, Banda..." 
                            value={item.list_data?.singers || ''} 
                            onChange={e => handleUpdateListSingers(idx, e.target.value)}
                            style={{ fontSize: '0.88rem', fontWeight: 500 }}
                          />
                        </div>
                      </div>

                      <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginTop: '4px', display: 'block' }}>
                        {isFinalPraise(item.title) ? 'Hino Final (1 hino de encerramento após o sermão):' : 'Hinos (normalmente 2 a 3 hinos):'}
                      </label>
                      {(item.list_data?.songs && item.list_data.songs.length > 0 ? item.list_data.songs : ['']).map((song, sIdx) => (
                        <div key={sIdx} style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                          <div style={{ flex: 1 }}>
                            <input 
                              type="text" 
                              className="form-input form-input-sm" 
                              placeholder={isFinalPraise(item.title) ? 'Hino Final (ex: Vem Espírito Santo - 585 NHA)' : `Hino ${sIdx + 1} (ex: Vem Espírito Santo - 585 NHA)`} 
                              value={song} 
                              onChange={e => handleUpdateListSong(idx, sIdx, e.target.value)}
                              style={{ fontSize: '0.85rem' }}
                            />
                          </div>
                          {!isFinalPraise(item.title) && (
                            <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '4px', color: 'var(--text-danger)' }} onClick={() => handleRemoveListSong(idx, sIdx)} title="Remover este hino">✖</button>
                          )}
                        </div>
                      ))}
                      {!isFinalPraise(item.title) && (
                        <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start', fontSize: '0.8rem', color: 'var(--primary)' }} onClick={() => handleAddListSong(idx)}>
                          + Adicionar Hino
                        </button>
                      )}
                    </div>
                  ) : (
                    <textarea
                      className="form-input"
                      style={{ fontSize: '0.85rem', backgroundColor: 'var(--background-secondary)', border: '1px dashed var(--border)', resize: 'vertical', minHeight: '40px' }}
                      placeholder={isMusical ? 'Detalhes (ex: Título da Música / Hino)' : 'Detalhes / Observações (opcional)'}
                      value={item.notes || ''}
                      onChange={(e) => handleUpdateItem(idx, 'notes', e.target.value)}
                      rows={1}
                    />
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <button className="btn btn-ghost" style={{ padding: '8px', color: 'var(--text-danger)' }} onClick={() => removeItem(idx)} title="Remover item da liturgia">
                    🗑️
                  </button>
                  <button className="btn btn-ghost" style={{ padding: '8px', color: 'var(--primary)' }} onClick={() => addItem(idx)} title="Adicionar abaixo">
                    ➕
                  </button>
                </div>

              </div>
            );
          })}

          {items.length === 0 && (
            <button className="btn btn-outline" style={{ padding: 'var(--space-4)' }} onClick={() => addItem(-1)}>
              + Adicionar Primeiro Item
            </button>
          )}

          {items.length > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '16px', gap: '12px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-outline"
                style={{ padding: '10px 16px', borderStyle: 'dashed', display: 'flex', alignItems: 'center', gap: '8px' }}
                onClick={() => addItem(items.length - 1)}
              >
                ➕ Adicionar Novo Item à Liturgia
              </button>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button className="btn btn-outline btn-sm" onClick={handleSave} disabled={saving}>
                  {saving ? 'Salvando...' : '💾 Salvar Liturgia'}
                </button>
                <button className={`btn btn-${copied ? 'success' : 'primary'} btn-sm`} onClick={copyToWhatsApp}>
                  {copied ? '✅ Copiado!' : '📱 Copiar WhatsApp'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {isGeneratingImage && (
        <div
          id="liturgia-print-view"
          style={{
            position: 'absolute', top: 0, left: 0, width: isTwoColumns ? '920px' : '480px',
            background: 'white', padding: '30px', color: 'black',
            zIndex: -100, fontFamily: 'sans-serif'
          }}
        >
          {/* Header styling */}
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: '24px', paddingBottom: '16px', borderBottom: '2px solid #f3f4f6' }}>
            <img src="/icon.jpg" alt="Logo" style={{ width: '60px', height: '60px', borderRadius: '16px', objectFit: 'cover', border: '2px solid #e5e7eb' }} />
            <div style={{ flex: 1, textAlign: 'center' }}>
              <h2 style={{ fontSize: '26px', margin: '0 0 4px 0', color: '#1f2937', fontFamily: 'Georgia, serif', fontWeight: 800 }}>{event.title}</h2>
              <div style={{ fontSize: '14px', color: '#6b7280', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                <span style={{ marginRight: '12px' }}>📅 {formatDateShort(event.date)}</span>
                <span>⏰ {formatTime(event.start_time)}</span>
              </div>
            </div>
            <div style={{ width: '60px' }}></div> {/* Spacer for centering */}
          </div>

          {/* Sonoplasta */}
          <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '12px', marginBottom: '24px', display: 'flex', alignItems: 'center', gap: '12px', border: '1px solid #e2e8f0' }}>
            <span style={{ fontSize: '24px' }}>🔊</span>
            <div>
              <div style={{ fontSize: '11px', color: '#64748b', textTransform: 'uppercase', letterSpacing: '1px', fontWeight: 700 }}>Sonoplastia do dia</div>
              <div style={{ fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>
                {formatName(event.sound_person?.name || event.participants?.find((p: any) => p.role?.name?.toLowerCase().includes('sonoplasta'))?.person?.name || 'A Definir')}
              </div>
            </div>
          </div>

          {/* Items Container */}
          {(() => {
            const renderItemCard = (item: LocalLiturgyItem, idx: number) => {
              const isMusical = isMusicalItem(item.title);
              return (
                <div
                  key={item.id || idx}
                  style={{
                    display: 'flex',
                    background: '#f8fafc',
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    padding: '10px 14px',
                    gap: '12px',
                    alignItems: 'flex-start',
                    boxSizing: 'border-box'
                  }}
                >
                  <div
                    style={{
                      fontWeight: 800,
                      fontSize: '16px',
                      width: '52px',
                      minWidth: '52px',
                      color: '#4f46e5',
                      flexShrink: 0,
                      paddingTop: '1px'
                    }}
                  >
                    {formatTime(item.calculated_time)}
                  </div>

                  <div style={{ width: '2px', background: '#cbd5e1', borderRadius: '2px', alignSelf: 'stretch', minHeight: '22px' }}></div>

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 'bold', fontSize: '16px', color: '#0f172a' }}>{item.title}</div>

                    {(item.is_offering || isOfferingItem(item.title)) && item.offering_data && formatOfferingNames(item.offering_data) ? (
                      <div style={{ fontSize: '13px', color: '#475569', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        💰 <span style={{ fontWeight: 600 }}>{formatOfferingNames(item.offering_data)}</span>
                      </div>
                    ) : (item.is_list || isMusical) && item.list_data && (item.list_data.songs?.some(s => s && s.trim()) || item.list_data.leader || item.list_data.singers) ? (
                      <div style={{ marginTop: '6px', background: '#ffffff', padding: '8px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                        <div style={{ fontSize: '13px', color: '#475569', fontWeight: 700, marginBottom: '2px' }}>
                          🎤 {formatPraiseTeam(item.list_data.leader, item.list_data.singers) || 'Equipe'}:
                        </div>
                        <ul style={{ margin: 0, paddingLeft: '20px', fontSize: '13px', color: '#334155' }}>
                          {item.list_data.songs.filter(s => s && s.trim()).map((song, i) => (
                            <li key={i} style={{ marginBottom: '2px' }}>{song}</li>
                          ))}
                        </ul>
                      </div>
                    ) : isMusical && (item.person_name || item.notes) ? (
                      <div style={{ marginTop: '6px', background: '#ffffff', padding: '8px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                        {item.person_name && (
                          <div style={{ fontSize: '13px', color: '#475569', fontWeight: 700, marginBottom: item.notes ? '2px' : 0 }}>
                            🎤 {formatName(item.person_name)}:
                          </div>
                        )}
                        {item.notes && (
                          <ul style={{ margin: 0, paddingLeft: '20px', fontSize: '13px', color: '#334155' }}>
                            <li style={{ marginBottom: '2px' }}>{item.notes}</li>
                          </ul>
                        )}
                      </div>
                    ) : (
                      item.person_name && <div style={{ fontSize: '14px', color: '#475569', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>👤 <span style={{ fontWeight: 600 }}>{formatName(item.person_name)}</span></div>
                    )}

                    {!item.is_list && !isMusical && !item.is_offering && item.notes && (
                      <div style={{ fontSize: '13px', color: '#64748b', marginTop: '6px', fontStyle: 'italic' }}>📌 {item.notes}</div>
                    )}
                  </div>

                  <div style={{ color: '#94a3b8', fontSize: '12px', fontWeight: 700, alignSelf: 'flex-start', paddingTop: '2px', flexShrink: 0, marginLeft: '6px' }}>{item.duration_minutes}m</div>
                </div>
              );
            };

            if (!isTwoColumns) {
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {items.map((item, idx) => renderItemCard(item, idx))}
                </div>
              );
            }

            // Calculate optimal split index to balance visual height between the two columns
            const weights = items.map(item => {
              let w = 1;
              if ((item.is_list || isMusicalItem(item.title)) && item.list_data?.songs && item.list_data.songs.length > 0) {
                w += item.list_data.songs.filter(s => s && s.trim()).length * 0.45;
              }
              if ((item.is_offering || isOfferingItem(item.title)) && item.offering_data && (item.offering_data.diacono1 || item.offering_data.oracao)) {
                w += 0.4;
              }
              if (item.notes) {
                w += 0.3;
              }
              return w;
            });
            const totalWeight = weights.reduce((a, b) => a + b, 0);
            let current = 0;
            let splitIndex = Math.ceil(items.length / 2);
            let minDiff = Infinity;
            for (let i = 0; i < items.length; i++) {
              current += weights[i];
              const diff = Math.abs(current - (totalWeight - current));
              if (diff < minDiff) {
                minDiff = diff;
                splitIndex = i + 1;
              }
            }

            const col1 = items.slice(0, splitIndex);
            const col2 = items.slice(splitIndex);

            return (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', alignItems: 'start' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {col1.map((item, idx) => renderItemCard(item, idx))}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {col2.map((item, idx) => renderItemCard(item, splitIndex + idx))}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Datalist com os membros da igreja para autocompletar Diáconos e Oração */}
      <datalist id="church-members-list">
        {churchPeople.map((p) => (
          <option key={p.id} value={p.name} />
        ))}
      </datalist>
    </>
  );
}
