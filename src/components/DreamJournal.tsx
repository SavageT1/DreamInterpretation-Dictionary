import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import FEATURED_OFFER_IMAGE from '../../som-sleep-powder-drink-mix-all-flavors.jpeg';
import { trackEvent } from '../lib/analytics';
import { auth, db, googleProvider } from '../lib/firebase';
import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { collection, deleteDoc, deleteField, doc, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';

type VaultEntry = {
  id: string;
  title: string;
  dream: string;
  dreamBookNotes: string;
  interpretation: string;
  createdAt: string;
  starred: boolean;
  // Dream date chosen by the visitor. Kept on this device only until the
  // Firestore rules allow it in the cloud (see firestore.rules).
  dreamDate?: string;
};

// Mirrors the Firestore rules in firestore.rules (field names and size limits).
// Anything that does not fit is dropped before it is written to the cloud.
function toCloudEntry(value: unknown): VaultEntry | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || id.length > 128 || id.includes('/')) return null;
  const text = (field: unknown, max: number) =>
    typeof field === 'string' ? field.slice(0, max) : null;
  const title = text(raw.title, 200);
  const dream = text(raw.dream, 6000);
  const dreamBookNotes = text(raw.dreamBookNotes, 2000);
  const interpretation = text(raw.interpretation, 12000);
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString();
  if (title === null || dream === null || dreamBookNotes === null || interpretation === null) {
    return null;
  }
  return {
    id,
    title,
    dream,
    dreamBookNotes,
    interpretation,
    createdAt,
    starred: raw.starred === true,
    ...(typeof raw.dreamDate === 'string' && raw.dreamDate ? { dreamDate: raw.dreamDate.slice(0, 10) } : {}),
  };
}

function readLocalVault(): VaultEntry[] {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    const parsed = stored ? (JSON.parse(stored) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((raw) => {
        const entry = toCloudEntry(raw);
        if (!entry) return null;
        const dreamDate = (raw as { dreamDate?: unknown }).dreamDate;
        return typeof dreamDate === 'string' && dreamDate ? { ...entry, dreamDate } : entry;
      })
      .filter((entry): entry is VaultEntry => entry !== null);
  } catch {
    return [];
  }
}

function writeLocalVault(entries: VaultEntry[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage can be blocked (private mode, strict settings). The app still works.
  }
}

// Browsers that block popups (and most in-app browsers) fall back to a full-page redirect.
const REDIRECT_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/operation-not-supported-in-this-environment',
  'auth/web-storage-unsupported',
]);

type PlanId = 'weekly' | 'monthly' | 'annual';

const STORAGE_KEY = 'dream-interpretation-dictionary:vault:v1';
const DRAFT_KEY = 'dream-interpretation-dictionary:draft:v1';
type DreamDraft = { dream: string; dreamDate: string; dreamBookNotes: string };
function readDreamDraft(): DreamDraft {
  try {
    const data = JSON.parse(window.localStorage.getItem(DRAFT_KEY) || '{}') as Partial<DreamDraft>;
    return {
      dream: typeof data.dream === 'string' ? data.dream : '',
      dreamDate: typeof data.dreamDate === 'string' ? data.dreamDate : '',
      dreamBookNotes: typeof data.dreamBookNotes === 'string' ? data.dreamBookNotes : '',
    };
  } catch {
    return { dream: '', dreamDate: '', dreamBookNotes: '' };
  }
}
function writeDreamDraft(draft: DreamDraft): boolean {
  try {
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}
const FREE_ENTRY_LIMIT = 3;
const FREE_INTERPRETATION_LIMIT = 3;

const PLAN_DETAILS: Record<PlanId, { label: string; price: string; cadence: string; was?: string; save?: string }> = {
  weekly: { label: 'Weekly', price: '$3.99', cadence: '/ week' },
  monthly: { label: 'Monthly', price: '$8.99', cadence: '/ month' },
  annual: { label: 'Annual', price: '$49.99', cadence: '/ year', was: '$207.48', save: 'Save 76% vs. weekly · best value' },
};

const FEATURED_OFFER_URL = 'https://somsleep.sjv.io/5kqA5L';
const FEATURED_PROJECT_URL = 'https://upwork.pxf.io/enQqRz';
const FEATURED_TOOL_URL = 'https://muzzle.sjv.io/oNGznm';
const FEATURED_QUIET_URL = 'https://quiettimellc.sjv.io/0GnmmJ';
const FEATURED_HUB_URL = 'https://hubsparkinc.sjv.io/c/5677401/3764648/47578';
const FEATURED_SLEEP_URL = 'https://sleepcyclecreator.sjv.io/c/5677401/2545291/26752';
const FEATURED_NATURAL_URL = 'https://nuleafnaturals.sjv.io/c/5677401/659367/10322';
const FEATURED_REWARX_URL = 'https://rewarxlimited.pxf.io/VOQZNO';
const FEATURED_REWARX_STUDIO_URL = 'https://rewarxlimited.pxf.io/c/5677401/3953964/49656';

type PartnerLink = {
  href: string;
  label: string;
  title: string;
  description: string;
  buttonLabel: string;
  thumbnail: string;
  gradient: string;
  imageSrc?: string;
  imageAlt?: string;
  meta?: string;
};

const partnerLinks: PartnerLink[] = [
  {
    href: FEATURED_OFFER_URL,
    label: 'Sleep pick',
    title: 'Sleep support',
    description: 'A useful option for your dream and sleep routine.',
    buttonLabel: 'View',
    thumbnail: 'ZZ',
    gradient: 'from-fuchsia-500/90 via-purple-500/70 to-cyan-400/70',
    imageSrc: FEATURED_OFFER_IMAGE,
    imageAlt: 'Som Sleep product image',
    meta: 'Sleep routine',
  },
  {
    href: FEATURED_PROJECT_URL,
    label: 'Work pick',
    title: 'Project support',
    description: 'Helpful if you want outside help with writing, design, or site features.',
    buttonLabel: 'Open',
    thumbnail: 'UP',
    gradient: 'from-emerald-500/80 via-teal-500/70 to-sky-400/70',
    meta: 'Support work',
  },
  {
    href: FEATURED_TOOL_URL,
    label: 'Focus pick',
    title: 'Calmer browsing and focus',
    description: 'A useful companion if you want fewer interruptions while writing or journaling.',
    buttonLabel: 'Open',
    thumbnail: 'MF',
    gradient: 'from-indigo-500/80 via-violet-500/70 to-fuchsia-400/70',
    meta: 'Focus boost',
  },
  {
    href: FEATURED_QUIET_URL,
    label: 'Quiet pick',
    title: 'Evening reset',
    description: 'A simple option for a calmer night routine before sleep.',
    buttonLabel: 'View',
    thumbnail: 'QT',
    gradient: 'from-amber-500/80 via-orange-500/70 to-rose-400/70',
    meta: 'Night reset',
  },
  {
    href: FEATURED_HUB_URL,
    label: 'More picks',
    title: 'Helpful support',
    description: 'Another useful option if you want a simple extra resource.',
    buttonLabel: 'Open',
    thumbnail: 'HS',
    gradient: 'from-sky-500/80 via-blue-500/70 to-indigo-400/70',
    meta: 'Resource pick',
  },
  {
    href: FEATURED_SLEEP_URL,
    label: 'Sleep boost',
    title: 'Improve your sleep',
    description: 'A simple sleep-focused recommendation for the sidebar.',
    buttonLabel: 'View',
    thumbnail: 'SL',
    gradient: 'from-cyan-500/80 via-sky-500/70 to-blue-400/70',
    meta: 'Sleep support',
  },
  {
    href: FEATURED_NATURAL_URL,
    label: 'Wellness pick',
    title: 'Natural support',
    description: 'A wellness option to round out the recommendations area.',
    buttonLabel: 'View',
    thumbnail: 'NL',
    gradient: 'from-lime-500/80 via-emerald-500/70 to-green-400/70',
    meta: 'Wellness',
  },
  {
    href: FEATURED_REWARX_URL,
    label: 'New pick',
    title: 'Improve your sleep',
    description: 'A simple sleep-focused recommendation for the sidebar.',
    buttonLabel: 'View',
    thumbnail: 'RX',
    gradient: 'from-rose-500/80 via-pink-500/70 to-fuchsia-400/70',
    meta: 'New pick',
  },
  {
    href: FEATURED_REWARX_STUDIO_URL,
    label: 'Studio pick',
    title: 'AI Product Photography for Ecommerce',
    description:
      'Commercial-quality product visuals for stores, marketplaces, and social media.',
    buttonLabel: 'View',
    thumbnail: 'RW',
    gradient: 'from-slate-500/80 via-zinc-500/70 to-neutral-400/70',
    meta: 'Ecommerce asset',
  },
];

function createId() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function pickTitle(dream: string) {
  const cleaned = dream.trim().replace(/\s+/g, ' ');
  if (!cleaned) return 'Untitled dream';

  return cleaned.length > 42 ? `${cleaned.slice(0, 42).trimEnd()}...` : cleaned;
}

// Pull the AI's closing "Questions to consider" out of a reading so each
// question can be answered for a focused follow-up. Tolerates numbered,
// bulleted, or plain-line formats.
function extractQuestions(reading: string) {
  const lines = reading.split(/\r?\n/);
  const headingIndex = lines.findIndex((line) =>
    /questions?\s+to\s+consider/i.test(line.replace(/[#*_>`]/g, '')),
  );
  if (headingIndex === -1) return [];
  const questions: string[] = [];
  for (let i = headingIndex + 1; i < lines.length && questions.length < 3; i += 1) {
    const cleaned = lines[i]
      .replace(/[#*_>`]/g, '')
      .replace(/^\s*(?:\d+[.)\-:]|[-•*])\s*/, '')
      .trim();
    if (!cleaned || cleaned.length > 300) continue;
    questions.push(cleaned);
  }
  return questions;
}

// Minimal, dependency-free speech-to-text using the browser's native
// SpeechRecognition API. Degrades silently to "unsupported" on browsers
// that don't implement it (older Firefox, some in-app webviews).
function useSpeechToText(onTranscript: (text: string) => void) {
  const [isListening, setIsListening] = useState(false);
  const [isSupported, setIsSupported] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const recognitionRef = useRef<any>(null);
  const baseTextRef = useRef('');

  useEffect(() => {
    const SpeechRecognitionCtor =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (!SpeechRecognitionCtor) {
      setIsSupported(false);
      return;
    }

    const recognition = new SpeechRecognitionCtor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';

    recognition.onresult = (event: any) => {
      let finalTranscript = '';
      let interimTranscript = '';
      for (let i = 0; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
          finalTranscript += event.results[i][0].transcript;
        } else {
          interimTranscript += event.results[i][0].transcript;
        }
      }
      onTranscript(`${baseTextRef.current} ${finalTranscript}${interimTranscript}`.trim());
    };
    recognition.onstart = () => {
      setIsListening(true);
      setErrorMessage('');
    };
    recognition.onend = () => setIsListening(false);
    recognition.onerror = (event: { error?: string }) => {
      setIsListening(false);
      const error = event.error || '';
      setErrorMessage(
        error === 'not-allowed' || error === 'service-not-allowed'
          ? 'Microphone access is blocked. Allow microphone access for this site, then try again.'
          : error === 'no-speech'
            ? 'No speech was detected. Try again and speak after the microphone activates.'
            : error === 'audio-capture'
              ? 'No working microphone was found on this device.'
              : 'Voice input stopped unexpectedly. Please try again.',
      );
    };

    recognitionRef.current = recognition;

    return () => {
      recognition.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function start(currentText: string) {
    if (!recognitionRef.current) return;
    baseTextRef.current = currentText.trim();
    setErrorMessage('');
    try {
      recognitionRef.current.start();
    } catch {
      setErrorMessage('Voice input is already starting. Please wait a moment and try again.');
    }
  }

  function stop() {
    if (!recognitionRef.current) return;
    recognitionRef.current.stop();
    setIsListening(false);
  }

  function toggle(currentText: string) {
    if (isListening) {
      stop();
    } else {
      start(currentText);
    }
  }

  return { isListening, isSupported, errorMessage, toggle };
}

function DreamCalendar({ entries, onSelect }: { entries: VaultEntry[]; onSelect: (date: string, entry?: VaultEntry) => void }) {
  const latest = entries[0]?.createdAt ? new Date(entries[0].createdAt) : new Date();
  const [month, setMonth] = useState(new Date(latest.getFullYear(), latest.getMonth(), 1));
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const firstDay = new Date(year, monthIndex, 1).getDay();
  const byDay = new Map<string, VaultEntry[]>();

  entries.forEach((entry) => {
    const key = entry.dreamDate || new Date(entry.createdAt).toLocaleDateString('en-CA');
    byDay.set(key, [...(byDay.get(key) || []), entry]);
  });

  return <section className="dream-calendar mt-5" aria-label="Dream calendar">
    <div className="flex items-center justify-between gap-3"><div><p className="text-sm font-semibold text-slate-950">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</p><p className="text-xs text-slate-600">Dream logo = entry saved</p></div><div className="flex gap-1"><button type="button" aria-label="Previous month" onClick={() => setMonth(new Date(year, monthIndex - 1, 1))} className="calendar-nav">‹</button><button type="button" aria-label="Next month" onClick={() => setMonth(new Date(year, monthIndex + 1, 1))} className="calendar-nav">›</button></div></div>
    <div className="calendar-grid mt-3">{['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((day, index) => <span key={`${day}-${index}`} className="calendar-weekday">{day}</span>)}{Array.from({ length: firstDay }).map((_, index) => <span key={`empty-${index}`} className="calendar-day calendar-empty" />)}{Array.from({ length: daysInMonth }, (_, index) => { const day = index + 1; const key = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`; const dayEntries = byDay.get(key) || []; return <button key={key} type="button" className={`calendar-day ${dayEntries.length ? 'calendar-has-entry' : ''}`} onClick={() => onSelect(key, dayEntries[0])} aria-label={dayEntries.length ? `${day} with dream entry` : `${day}`}><span>{day}</span>{dayEntries.length ? <img src="/dream-brand-icon.png" alt="" /> : null}</button>; })}</div>
  </section>;
}

export default function DreamJournal() {
  const [dream, setDream] = useState('');
  const [dreamDate, setDreamDate] = useState('');
  const [dreamBookNotes, setDreamBookNotes] = useState('');
  const [draftReady, setDraftReady] = useState(false);
  const [draftWarning, setDraftWarning] = useState(false);
  const [title, setTitle] = useState('');
  const [interpretation, setInterpretation] = useState('');
  const [interpretedDream, setInterpretedDream] = useState('');
  const [isInterpreting, setIsInterpreting] = useState(false);
  const [interpretationError, setInterpretationError] = useState('');
  const [freeInterpretationsLeft, setFreeInterpretationsLeft] = useState(FREE_INTERPRETATION_LIMIT);
  const [isPremium, setIsPremium] = useState(false);
  const [isCheckingAccess, setIsCheckingAccess] = useState(true);
  const [accessVerificationFailed, setAccessVerificationFailed] = useState(false);
  const [paymentsEnabled, setPaymentsEnabled] = useState(false);
  const [isStartingCheckout, setIsStartingCheckout] = useState(false);
  const [checkoutPlan, setCheckoutPlan] = useState<PlanId | null>(null);
  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterStatus, setNewsletterStatus] = useState('');
  const [isJoiningNewsletter, setIsJoiningNewsletter] = useState(false);
  const [vault, setVault] = useState<VaultEntry[]>([]);
  const [member, setMember] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isCloudSyncing, setIsCloudSyncing] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showPaywall, setShowPaywall] = useState(false);
  const [isReadingAloud, setIsReadingAloud] = useState(false);
  const [hasShownPaywallThisReading, setHasShownPaywallThisReading] = useState(false);
  const [followUps, setFollowUps] = useState<Array<{ question: string; answer: string; reading: string }>>([]);
  const [activeQuestion, setActiveQuestion] = useState<string | null>(null);
  const [followUpAnswer, setFollowUpAnswer] = useState('');
  const [isFollowUpLoading, setIsFollowUpLoading] = useState(false);
  const [followUpError, setFollowUpError] = useState('');
  const interpretTimer = useRef<number | null>(null);
  const pendingDream = useRef('');
  const hasTrackedDreamStart = useRef(false);

  const speech = useSpeechToText((text) => setDream(text));

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const voiceCacheRef = useRef<Map<string, string>>(new Map());
  const [isLoadingVoice, setIsLoadingVoice] = useState(false);
  const [voiceError, setVoiceError] = useState('');

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  function stopVoice() {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setIsReadingAloud(false);
  }

  function playVoiceUrl(url: string) {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    const audio = new Audio(url);
    audioRef.current = audio;
    audio.onended = () => setIsReadingAloud(false);
    audio.onerror = () => setIsReadingAloud(false);
    audio.play().then(
      () => setIsReadingAloud(true),
      () => setIsReadingAloud(false),
    );
  }

  async function toggleReadAloud() {
    if (!hasFreshReading || isLoadingVoice) return;
    if (isReadingAloud) {
      stopVoice();
      return;
    }

    trackEvent('dream_read_aloud_started');
    const text = interpretation;
    setVoiceError('');
    const cached = voiceCacheRef.current.get(text);
    if (cached) {
      playVoiceUrl(cached);
      return;
    }

    setIsLoadingVoice(true);
    try {
      const response = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) throw new Error('Voiceover could not be generated.');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      voiceCacheRef.current.set(text, url);
      playVoiceUrl(url);
    } catch {
      setVoiceError('Voiceover is unavailable right now. Please try again.');
      setIsReadingAloud(false);
    } finally {
      setIsLoadingVoice(false);
    }
  }

  useEffect(() => {
    setVault(readLocalVault());
  }, []);

  // Restore only after mount so the prerendered HTML hydrates consistently.
  // Do not autosave an empty initial render over an existing draft.
  useEffect(() => {
    const existing = readDreamDraft();
    setDream(existing.dream);
    setDreamDate(existing.dreamDate);
    setDreamBookNotes(existing.dreamBookNotes);
    setDraftReady(true);
  }, []);

  // Preserve unfinished dreams through sign-in redirects, refreshes and checkout.
  useEffect(() => {
    if (!draftReady) return;
    setDraftWarning(!writeDreamDraft({ dream, dreamDate, dreamBookNotes }));
  }, [draftReady, dream, dreamDate, dreamBookNotes]);

  useEffect(() => {
    // Completes a sign-in that was handed off to a full-page redirect.
    getRedirectResult(auth).catch(() => {
      setAccountError('Sign-in could not be completed. Please try again.');
    });
    return onAuthStateChanged(auth, (nextMember) => {
      setMember(nextMember);
      setAuthReady(true);
      if (nextMember) void migrateLocalVault(nextMember);
    });
  }, []);

  useEffect(() => {
    if (!authReady || !member) return;
    setIsCloudSyncing(true);
    const dreams = collection(db, 'users', member.uid, 'dreams');
    const unsubscribe = onSnapshot(
      dreams,
      (snapshot) => {
        const cloudVault = snapshot.docs
          .map((item) => toCloudEntry({ ...item.data(), id: item.id }))
          .filter((entry): entry is VaultEntry => entry !== null);
        setVault(cloudVault);
        setIsCloudSyncing(false);
        setAccountError('');
      },
      () => {
        setIsCloudSyncing(false);
        setAccountError('Cloud sync is not ready yet. Your local dreams remain on this device.');
      },
    );
    return unsubscribe;
  }, [authReady, member]);

  useEffect(() => {
    if (!authReady) return;
    let current = true;
    setIsCheckingAccess(true);
    setAccessVerificationFailed(false);
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get('session_id');
    accountHeaders().then((headers) => (
      params.get('checkout') === 'success' && sessionId
        ? fetch(`/api/verify-purchase?session_id=${encodeURIComponent(sessionId)}`, { headers })
        : fetch('/api/access', { headers })
    ))
      .then(async (response) => {
        const data = (await response.json()) as {
          premium?: boolean;
          paymentsEnabled?: boolean;
          freeRemaining?: number | null;
          plan?: PlanId;
          transactionId?: string;
          value?: number;
          currency?: string;
          error?: string;
        };
        if (!response.ok) throw new Error(data.error || 'Unable to verify access.');
        if (!current) return;
        setIsPremium(Boolean(data.premium));
        setPaymentsEnabled(Boolean(data.paymentsEnabled) || Boolean(data.premium));
        if (typeof data.freeRemaining === 'number') {
          setFreeInterpretationsLeft(data.freeRemaining);
        }
        if (sessionId && data.plan && data.transactionId && typeof data.value === 'number') {
          trackEvent('purchase', {
            transaction_id: data.transactionId,
            value: data.value,
            currency: data.currency || 'USD',
            items: [{
              item_id: `dream_premium_${data.plan}`,
              item_name: `DREAM Premium ${data.plan}`,
              price: data.value,
              quantity: 1,
            }],
          });
          trackEvent('premium_checkout_completed', { source: 'stripe_checkout' });
        }
        window.history.replaceState({}, '', window.location.pathname);
      })
      .catch(() => {
        if (!current) return;
        setAccessVerificationFailed(true);
        setAccountError('Membership access could not be verified. Please try again before purchasing.');
        if (sessionId) {
          setInterpretationError('Your payment is processing, but premium access could not be verified yet.');
        }
      })
      .finally(() => {
        if (current) setIsCheckingAccess(false);
      });
    return () => { current = false; };
  }, [authReady, member]);

  useEffect(() => {
    if (member) return;
    writeLocalVault(vault);
  }, [member, vault]);

  async function accountHeaders(user: User | null = member) {
    if (!user) return {};
    return { Authorization: `Bearer ${await user.getIdToken()}` };
  }

  // Copies dreams saved on this device into the signed-in account. Entries that
  // fail stay on the device so nothing is lost; the next sign-in retries them.
  async function migrateLocalVault(user: User) {
    const localEntries = readLocalVault();
    if (localEntries.length === 0) return;
    const results = await Promise.allSettled(localEntries.map((entry) =>
      setDoc(doc(db, 'users', user.uid, 'dreams', entry.id), entry, { merge: true }),
    ));
    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed === 0) {
      writeLocalVault([]);
    } else {
      setAccountError(
        `${failed} dream${failed === 1 ? ' is' : 's are'} still saved only on this device. Sign in again to retry.`,
      );
    }
  }

  async function handleSignIn(): Promise<User | null> {
    setIsSigningIn(true);
    setAccountError('');
    // Never leave the button stuck on "Connecting…" — if the sign-in popup
    // hangs or is lost, release the UI and explain what happened.
    const signInTimeout = window.setTimeout(() => {
      setIsSigningIn(false);
      setAccountError('Sign-in is taking too long. If a sign-in window opened, finish it there; otherwise check for a blocked popup and try again.');
    }, 60000);
    try {
      const result = await signInWithPopup(auth, googleProvider);
      trackEvent('login', { method: 'Google' });
      trackEvent('member_signed_in');
      return result.user;
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      if (typeof code === 'string' && REDIRECT_FALLBACK_CODES.has(code)) {
        // Hands off to Google and returns here; getRedirectResult finishes the sign-in.
        try {
          await signInWithRedirect(auth, googleProvider);
          return null;
        } catch {
          setAccountError('Sign-in could not be completed. Please try again.');
          return null;
        }
      }
      const message = error instanceof Error ? error.message : '';
      setAccountError(
        message.includes('unauthorized-domain')
          ? 'Sign-in is not available on this address yet. Please use www.dreaminterpretation-dictionary.com.'
          : message.includes('network-request-failed')
            ? 'Connection problem. Check your internet and try again.'
            : message.includes('too-many-requests')
              ? 'Too many sign-in attempts. Wait a minute and try again.'
              : message.includes('popup-closed') || message.includes('cancelled-popup')
                ? 'Sign-in was cancelled.'
                : 'Sign-in could not be completed. Please try again.',
      );
      return null;
    } finally {
      window.clearTimeout(signInTimeout);
      setIsSigningIn(false);
    }
  }

  async function handleSignOut() {
    try {
      await signOut(auth);
    } catch {
      setAccountError('Sign-out did not complete. Please try again.');
      return;
    }
    setVault([]);
    setIsPremium(false);
    setIsCheckingAccess(true);
    trackEvent('member_signed_out');
  }

  useEffect(() => {
    return () => {
      if (interpretTimer.current !== null) {
        window.clearTimeout(interpretTimer.current);
      }
    };
  }, []);

  useEffect(() => {
    if (isInterpreting && dream.trim() !== pendingDream.current) {
      if (interpretTimer.current !== null) {
        window.clearTimeout(interpretTimer.current);
        interpretTimer.current = null;
      }

      setIsInterpreting(false);
      setInterpretation('');
      setInterpretedDream('');
      pendingDream.current = '';
    }
  }, [dream, isInterpreting]);

  const freeSlotsLeft = Math.max(0, FREE_ENTRY_LIMIT - vault.length);
  const orderedVault = useMemo(
    () => [...vault].sort((a, b) => Number(b.starred) - Number(a.starred) || b.createdAt.localeCompare(a.createdAt)),
    [vault],
  );
  const liveTitle = title.trim() || (dream.trim() ? pickTitle(dream) : '');
  const hasDreamText = dream.trim().length > 0;
  const hasFreshReading = interpretedDream === dream.trim() && interpretation.trim().length > 0;
  const displayedInterpretation = isInterpreting ? '' : hasFreshReading ? interpretation : '';
  const followUpQuestions = useMemo(
    () => (hasFreshReading ? extractQuestions(interpretation) : []),
    [hasFreshReading, interpretation],
  );

  const isMemberView = authReady && !!member;
  const memberName = member?.displayName?.trim() || member?.email?.split('@')[0] || 'Dreamer';
  const latestEntry = useMemo(
    () =>
      vault.reduce<VaultEntry | null>(
        (latest, entry) => (!latest || entry.createdAt > latest.createdAt ? entry : latest),
        null,
      ),
    [vault],
  );
  const dreamsThisMonth = useMemo(() => {
    const now = new Date();
    return vault.filter((entry) => {
      const created = new Date(entry.createdAt);
      return created.getFullYear() === now.getFullYear() && created.getMonth() === now.getMonth();
    }).length;
  }, [vault]);

  function scrollToDreamForm() {
    const form = document.getElementById('dream-entry');
    if (form) form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function startNewDream() {
    trackEvent('new_dream_started', { source: 'member_dashboard' });
    scrollToDreamForm();
    window.setTimeout(() => {
      const field = document.getElementById('dream-description') as HTMLTextAreaElement | null;
      if (field) field.focus({ preventScroll: true });
    }, 650);
  }

  function chooseCalendarDate(date: string, entry?: VaultEntry) {
    if (entry && !handleLoad(entry)) return;
    setDreamDate(date);
    scrollToDreamForm();
  }

  function openDashboardEntry(entry: VaultEntry) {
    handleLoad(entry);
    scrollToDreamForm();
  }

  // Lightweight, client-side pattern insight derived from saved vault
  // entries. For a more accurate version, this belongs server-side
  // alongside the interpretation model.
  const patternInsight = useMemo(() => {
    if (orderedVault.length < 2) return null;
    const KEYWORDS: Record<string, string[]> = {
      'Unfamiliar places': ['unfamiliar', 'strange place', "didn't recognize", 'new house', 'new city'],
      'Losing something': ['lost', 'losing', 'missing', 'misplaced', 'cannot find'],
      Flying: ['flying', 'floated', 'floating', 'soaring'],
      'Being chased': ['chased', 'chasing', 'running from', 'pursued'],
      Water: ['ocean', 'water', 'rain', 'flood', 'swimming', 'river'],
    };
    const counts: Record<string, number> = {};
    orderedVault.forEach((entry) => {
      const text = `${entry.dream} ${entry.interpretation}`.toLowerCase();
      Object.entries(KEYWORDS).forEach(([label, terms]) => {
        if (terms.some((term) => text.includes(term))) {
          counts[label] = (counts[label] || 0) + 1;
        }
      });
    });
    const ranked = Object.entries(counts)
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1]);
    if (ranked.length === 0) return null;
    return { ranked, totalDreams: orderedVault.length };
  }, [orderedVault]);

  function handleDreamChange(nextDream: string) {
    // Persist synchronously before a redirect can interrupt the next render.
    setDraftWarning(!writeDreamDraft({ dream: nextDream, dreamDate, dreamBookNotes }));
    setDream(nextDream);
    setInterpretationError('');

    if (!hasTrackedDreamStart.current && nextDream.trim()) {
      hasTrackedDreamStart.current = true;
      trackEvent('dream_started', { source: 'dream_form' });
    }
  }

  async function handleNewsletterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = newsletterEmail.trim();
    if (!email || isJoiningNewsletter) return;
    setIsJoiningNewsletter(true);
    setNewsletterStatus('');
    trackEvent('newsletter_signup_clicked', { source: 'homepage' });
    try {
      const response = await fetch('/api/newsletter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = (await response.json()) as { message?: string; error?: string };
      if (!response.ok) throw new Error(data.error || 'Signup could not be completed.');
      setNewsletterStatus(data.message || 'You’re on the list for Dream Vault updates.');
      setNewsletterEmail('');
      trackEvent('newsletter_signup_completed', { source: 'homepage' });
    } catch (error) {
      setNewsletterStatus(error instanceof Error ? error.message : 'Signup could not be completed.');
      trackEvent('newsletter_signup_failed', { source: 'homepage' });
    } finally {
      setIsJoiningNewsletter(false);
    }
  }

  async function handleInterpret(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const cleanDream = dream.trim();
    if (!cleanDream) return;
    if (isCheckingAccess || accessVerificationFailed) {
      setInterpretationError('We could not finish checking your membership. Your dream text is saved on this device. Please try again when access verification is available.');
      return;
    }

    if (!isPremium && freeInterpretationsLeft <= 0) {
      setShowPaywall(true);
      return;
    }

    if (interpretTimer.current !== null) {
      window.clearTimeout(interpretTimer.current);
    }

    setIsInterpreting(true);
    setInterpretation('');
    setInterpretationError('');
    setSelectedId(null);
    stopVoice();
    setFollowUps([]);
    setActiveQuestion(null);
    setFollowUpAnswer('');
    setFollowUpError('');
    pendingDream.current = cleanDream;
    trackEvent('dream_interpretation_started', { source: 'dream_form' });

    try {
      const response = await fetch('/api/interpret', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await accountHeaders()) },
        body: JSON.stringify({ dream: cleanDream, notes: dreamBookNotes.trim() }),
      });
      const result = (await response.json()) as {
        interpretation?: string;
        error?: string;
        premium?: boolean;
        freeRemaining?: number | null;
        upgradeRequired?: boolean;
      };

      if (!response.ok || !result.interpretation?.trim()) {
        if (result.upgradeRequired) setFreeInterpretationsLeft(0);
        throw new Error(result.error || 'The interpretation service did not return a reading.');
      }

      const nextInterpretation = result.interpretation.trim();
      setInterpretation(nextInterpretation);
      setInterpretedDream(cleanDream);
      setTitle(pickTitle(cleanDream));
      setDreamBookNotes('');
      setIsPremium(Boolean(result.premium));
      if (typeof result.freeRemaining === 'number') {
        setFreeInterpretationsLeft(result.freeRemaining);
        // Show the paywall once, right after the reading that uses up
        // the last free interpretation — the highest-intent moment.
        if (!result.premium && result.freeRemaining <= 0 && !hasShownPaywallThisReading) {
          setHasShownPaywallThisReading(true);
          window.setTimeout(() => setShowPaywall(true), 900);
        }
      }
      trackEvent('dream_interpretation_completed', { source: 'dream_form' });
      // Keep every reading. It is saved to the vault right away, so leaving the
      // page and coming back does not lose it.
      autoSaveReading(cleanDream, nextInterpretation, dreamDate);
    } catch (error) {
      setInterpretationError(
        error instanceof Error ? error.message : 'The interpretation service is unavailable.',
      );
      trackEvent('dream_interpretation_error', { source: 'dream_form' });
    } finally {
      setIsInterpreting(false);
      pendingDream.current = '';
    }
  }

  async function submitFollowUp(question: string) {
    if (isFollowUpLoading) return;
    if (isCheckingAccess || accessVerificationFailed) {
      setFollowUpError('Membership verification is temporarily unavailable. Please try again.');
      return;
    }
    if (!isPremium && freeInterpretationsLeft <= 0) {
      setShowPaywall(true);
      return;
    }

    setIsFollowUpLoading(true);
    setFollowUpError('');
    trackEvent('followup_reading_started', { source: 'reading_questions' });

    try {
      const response = await fetch('/api/followup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await accountHeaders()) },
        body: JSON.stringify({
          dream: interpretedDream,
          interpretation,
          question,
          answer: followUpAnswer.trim(),
        }),
      });
      const result = (await response.json()) as {
        interpretation?: string;
        error?: string;
        premium?: boolean;
        freeRemaining?: number | null;
        upgradeRequired?: boolean;
      };

      if (!response.ok || !result.interpretation?.trim()) {
        if (result.upgradeRequired) {
          setFreeInterpretationsLeft(0);
          setShowPaywall(true);
        }
        throw new Error(result.error || 'The follow-up reading could not be completed.');
      }

      setFollowUps((current) => [
        ...current,
        { question, answer: followUpAnswer.trim(), reading: result.interpretation!.trim() },
      ]);
      setIsPremium(Boolean(result.premium));
      if (typeof result.freeRemaining === 'number') {
        setFreeInterpretationsLeft(result.freeRemaining);
      }
      setActiveQuestion(null);
      setFollowUpAnswer('');
      trackEvent('followup_reading_completed', { source: 'reading_questions' });
    } catch (error) {
      setFollowUpError(
        error instanceof Error ? error.message : 'The follow-up reading is unavailable.',
      );
    } finally {
      setIsFollowUpLoading(false);
    }
  }

  // Writes one reading to the vault: the cloud for signed-in members, this device otherwise.
  async function persistReading(entry: VaultEntry): Promise<boolean> {
    if (member) {
      try {
        await setDoc(doc(db, 'users', member.uid, 'dreams', entry.id), entry);
      } catch {
        return false;
      }
    } else {
      setVault((current) => [entry, ...current]);
    }
    setSelectedId(entry.id);
    return true;
  }

  function buildEntry(cleanDream: string, reading: string, notes: string, date: string): VaultEntry {
    const chosen = date ? new Date(`${date}T12:00:00`) : new Date();
    return {
      id: createId(),
      title: pickTitle(cleanDream),
      dream: cleanDream,
      dreamBookNotes: notes,
      interpretation: reading,
      createdAt: chosen.toISOString(),
      starred: false,
      ...(date ? { dreamDate: date } : {}),
    };
  }

  // Saves a new reading automatically, so it is never lost when the visitor leaves.
  // Free visitors keep the usual vault limit; past that, Save shows the paywall.
  async function autoSaveReading(cleanDream: string, reading: string, date: string) {
    if (!isPremium && !member && vault.length >= FREE_ENTRY_LIMIT) return;
    const entry = buildEntry(cleanDream, reading, '', date);
    const saved = await persistReading(entry);
    if (!saved) {
      setInterpretationError('This reading could not be saved. Use Save to try again.');
    }
  }

  async function handleSave() {
    const cleanDream = dream.trim();
    if (!cleanDream) return;

    const hasFreshReading = interpretedDream === cleanDream && interpretation.trim().length > 0;
    if (!hasFreshReading) return;

    // Already saved (automatically or earlier): nothing to add.
    if (vault.some((item) => item.dream === cleanDream && item.interpretation === interpretation)) {
      return;
    }
    if (!isPremium && vault.length >= FREE_ENTRY_LIMIT) {
      setShowPaywall(true);
      return;
    }
    const entry = buildEntry(cleanDream, interpretation, dreamBookNotes.trim(), dreamDate);
    const saved = await persistReading(entry);
    if (!saved) {
      setInterpretationError('This dream could not be synced. Please try again.');
      return;
    }
    trackEvent('dream_saved', { vault_size: vault.length + 1 });
  }

  // Moves a saved reading to another day. Members save the change to their account.
  async function moveReadingDate(id: string, date: string) {
    setVault((current) => current.map((item) =>
      item.id === id ? { ...item, dreamDate: date || undefined } : item,
    ));
    if (member) {
      try {
        await updateDoc(doc(db, 'users', member.uid, 'dreams', id), { dreamDate: date || deleteField() });
      } catch {
        setAccountError('That date could not be saved. Please try again.');
      }
    }
  }

  function handleLoad(entry: VaultEntry): boolean {
    if (dream.trim() && dream.trim() !== entry.dream && !window.confirm(
      'Opening this saved dream will replace the text currently in the editor. Your current draft remains stored on this device until you confirm. Continue?',
    )) {
      return false;
    }
    setDream(entry.dream);
    setDreamBookNotes(entry.dreamBookNotes);
    setTitle(entry.title);
    setInterpretation(entry.interpretation);
    setInterpretedDream(entry.dream);
    setSelectedId(entry.id);
    return true;
  }

  async function toggleStar(id: string) {
    const entry = vault.find((item) => item.id === id);
    if (member && entry) {
      try {
        await updateDoc(doc(db, 'users', member.uid, 'dreams', id), { starred: !entry.starred });
      } catch {
        setAccountError('That change could not be saved. Please try again.');
      }
      return;
    }
    setVault((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, starred: !entry.starred } : entry)),
    );
  }

  async function removeEntry(id: string) {
    if (member) {
      try {
        await deleteDoc(doc(db, 'users', member.uid, 'dreams', id));
      } catch {
        setAccountError('That dream could not be deleted. Please try again.');
        return;
      }
    } else {
    setVault((current) => current.filter((entry) => entry.id !== id));
    }
    if (selectedId === id) {
      setSelectedId(null);
    }
  }

  async function openBillingRoute(route: '/api/checkout' | '/api/portal', plan?: PlanId) {
    if (isCheckingAccess) {
      setAccountError('Checking your existing membership. Please try again shortly.');
      return;
    }
    if (accessVerificationFailed && route === '/api/checkout') {
      setAccountError('We could not verify your existing membership. Please retry after access is restored; you will not be sent to payment.');
      return;
    }
    setCheckoutPlan(plan ?? null);
    setInterpretationError('');

    // Subscriptions belong to a Google account, so sign in before checkout.
    let user: User | null = member;
    if (route === '/api/checkout' && !user) {
      user = await handleSignIn();
      if (!user) {
        setAccountError((current) => current || 'Sign in with Google to subscribe. Your saved dreams will stay with your account.');
        return;
      }
    }

    setIsStartingCheckout(true);
    try {
      const response = await fetch(route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await accountHeaders(user)) },
        // The backend defaults to "weekly" if no plan is sent, so this is
        // safe for the /api/portal call (which ignores the body).
        body: route === '/api/checkout' ? JSON.stringify({ plan: plan ?? 'weekly' }) : undefined,
      });
      const data = (await response.json()) as { url?: string; error?: string; alreadySubscribed?: boolean };
      if (response.status === 409 && data.alreadySubscribed) {
        setIsPremium(true);
        setShowPaywall(false);
        setAccountError('Your existing premium subscription was found. No additional payment is needed.');
        return;
      }
      if (!response.ok || !data.url) {
        throw new Error(data.error || 'Secure billing could not be opened.');
      }
      if (route === '/api/checkout') {
        const selectedPlan = plan ?? 'weekly';
        const planValues: Record<PlanId, number> = { weekly: 3.99, monthly: 8.99, annual: 49.99 };
        const value = planValues[selectedPlan];
        trackEvent('begin_checkout', {
          currency: 'USD',
          value,
          items: [{
            item_id: `dream_premium_${selectedPlan}`,
            item_name: `DREAM Premium ${selectedPlan}`,
            price: value,
            quantity: 1,
          }],
        });
        trackEvent('premium_checkout_started', { source: 'premium_card', plan: selectedPlan });
      }
      window.location.assign(data.url);
    } catch (error) {
      setInterpretationError(
        error instanceof Error ? error.message : 'Secure billing could not be opened.',
      );
      setIsStartingCheckout(false);
      setCheckoutPlan(null);
    } finally {
      if (window.location.href.startsWith(window.location.origin)) {
        setIsStartingCheckout(false);
        setCheckoutPlan(null);
      }
    }
  }

  function closePaywall() {
    setShowPaywall(false);
  }

  return (
    <main className="happy-site relative min-h-screen overflow-hidden bg-celestial-gradient text-slate-100">
      <div className="pointer-events-none absolute inset-0">
        <div className="nebula-glow-1 absolute -left-24 top-[-8rem] h-80 w-80 rounded-full bg-fuchsia-500/20 blur-3xl" />
        <div className="nebula-glow-2 absolute right-[-6rem] top-24 h-96 w-96 rounded-full bg-cyan-400/10 blur-3xl" />
        <div className="shooting-star-emitter" />
        <div className="shooting-star-emitter-2" />
      </div>

      <section className="relative mx-auto flex w-full max-w-7xl flex-col gap-8 px-4 py-10 sm:px-6 lg:px-8">
        <nav className="site-navigation" aria-label="Primary navigation">
          <a href="/" className="site-brand-name font-display text-sm font-bold uppercase tracking-[0.22em] text-white">Dream Interpretation Dictionary</a>
          <div className="site-navigation-links">
            <a href="#how-it-works">How it works</a>
            <a href="/blog">Blog</a>
            <a href="/dream-terms">Dream terms</a>
            <a href="/about">About</a>
            <a href="#dream-vault" className="private-vault-login">
              <span className="vault-login-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M5 10h14v10H5zM8 10V7a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/><path d="M12 14v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg></span>
              <span>Private Dream Vault</span>
              <span className="vault-login-action">{member ? 'Open' : 'Log in'}</span>
            </a>
          </div>
        </nav>

        {isMemberView ? (
          <section className="member-dashboard space-y-6" aria-label="Your dream dashboard">
            <div className="rounded-3xl border border-white/10 bg-slate-950/70 p-6 shadow-2xl shadow-black/30 backdrop-blur">
              <p className="text-sm font-bold uppercase tracking-[0.3em] text-cyan-300">Welcome back</p>
              <h1 className="mt-2 font-display text-3xl font-bold text-white sm:text-4xl">{memberName}</h1>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                {isPremium ? (
                  <span className="inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-400 px-4 py-2 text-xs font-bold uppercase tracking-wide text-slate-950">
                    <span aria-hidden="true">✦</span> Premium active — unlimited readings
                  </span>
                ) : (
                  <>
                    <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-slate-200">
                      Free plan — {freeInterpretationsLeft} free reading{freeInterpretationsLeft === 1 ? '' : 's'} left
                    </span>
                    <a href="#premium" className="text-xs font-semibold text-cyan-300 underline underline-offset-2">
                      Upgrade for unlimited
                    </a>
                  </>
                )}
              </div>
              <div className="mt-5 grid grid-cols-2 gap-3">
                <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                  <p className="font-display text-3xl font-bold text-white">{vault.length}</p>
                  <p className="mt-1 text-xs uppercase tracking-[0.2em] text-slate-400">Dreams saved</p>
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                  <p className="font-display text-3xl font-bold text-white">{dreamsThisMonth}</p>
                  <p className="mt-1 text-xs uppercase tracking-[0.2em] text-slate-400">Dreams this month</p>
                </div>
              </div>
              <button
                type="button"
                onClick={startNewDream}
                className="mt-5 inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-400 px-5 py-3 text-sm font-semibold text-slate-950 transition hover:scale-[1.01]"
              >
                <span aria-hidden="true">✦</span> Start a new dream
              </button>
            </div>

            <div className="grid gap-6 md:grid-cols-2">
              {latestEntry ? (
                <article className="rounded-3xl border border-white/10 bg-white/5 p-6">
                  <p className="text-sm uppercase tracking-[0.28em] text-slate-400">Continue where you left off</p>
                  <h2 className="mt-3 font-display text-2xl text-white">{latestEntry.title}</h2>
                  <p className="mt-1 text-xs uppercase tracking-[0.25em] text-slate-400">
                    {new Date(latestEntry.createdAt).toLocaleDateString()}
                  </p>
                  <p className="mt-3 line-clamp-2 text-sm leading-6 text-slate-300">{latestEntry.interpretation}</p>
                  <button
                    type="button"
                    onClick={() => openDashboardEntry(latestEntry)}
                    className="mt-4 inline-flex items-center justify-center rounded-full border border-cyan-300/30 bg-cyan-400/10 px-4 py-2.5 text-sm font-semibold text-cyan-100 transition hover:bg-cyan-400/20"
                  >
                    Open this dream
                  </button>
                </article>
              ) : (
                <article className="rounded-3xl border border-white/10 bg-white/5 p-6">
                  <p className="text-sm uppercase tracking-[0.28em] text-slate-400">Your vault is empty</p>
                  <h2 className="mt-3 font-display text-2xl text-white">No dreams saved yet</h2>
                  <p className="mt-2 text-sm leading-6 text-slate-300">
                    Record your first dream to start tracking symbols and patterns over time.
                  </p>
                  <button
                    type="button"
                    onClick={startNewDream}
                    className="mt-4 inline-flex items-center justify-center rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-400 px-5 py-3 text-sm font-semibold text-slate-950 transition hover:scale-[1.01]"
                  >
                    Record your first dream
                  </button>
                </article>
              )}

              {orderedVault.length > 0 ? (
                <section className="rounded-3xl border border-white/10 bg-slate-950/70 p-6" aria-label="Recent dreams">
                  <h2 className="font-display text-xl text-white">Recent dreams</h2>
                  <ul className="mt-4 space-y-2">
                    {orderedVault.slice(0, 5).map((entry) => (
                      <li key={entry.id}>
                        <button
                          type="button"
                          onClick={() => openDashboardEntry(entry)}
                          className="flex w-full items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-left transition hover:border-fuchsia-400/40 hover:bg-white/10"
                        >
                          <span className="block min-w-0 truncate text-sm font-semibold text-white">{entry.title}</span>
                          <span className="shrink-0 text-xs uppercase tracking-[0.2em] text-slate-400">
                            {new Date(entry.createdAt).toLocaleDateString()}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>

            <section className="rounded-3xl border border-white/10 bg-slate-950/70 p-6" aria-label="Dream calendar">
              <h2 className="font-display text-xl text-white">Dream calendar</h2>
              <p className="mt-1 text-xs text-slate-400">Days with a saved dream entry show the dream logo.</p>
              <DreamCalendar entries={orderedVault} onSelect={chooseCalendarDate} />
            </section>
          </section>
        ) : (
          <div className="dream-hero-grid">
            <header className="max-w-4xl py-4">
              <p className="mb-5 text-sm font-bold uppercase tracking-[0.3em] text-cyan-300">Save tonight&apos;s</p>
              <h1 className="font-display uppercase text-white">
                <span className="dream-hero-title block text-7xl font-black leading-[0.82] tracking-[-0.07em] sm:text-8xl lg:text-[9rem]">Dream</span>
                <span className="mt-4 block text-2xl font-bold tracking-[0.16em] text-cyan-200 sm:text-4xl">In Your</span>
                <span className="mt-2 block text-sm font-bold tracking-[0.5em] text-fuchsia-300 sm:text-base">Private Dream Vault</span>
              </h1>
              <p className="mt-7 max-w-3xl text-lg font-semibold leading-tight text-slate-200 sm:text-2xl">
                Describe a dream, discover possible meanings, and save recurring symbols and patterns in your private <span className="text-fuchsia-300">Dream Vault</span>.
              </p>
              <p className="hero-start mt-4 text-lg font-bold uppercase tracking-[0.22em] text-cyan-300">Start here.</p>
            </header>
            <div className="dream-orbit" aria-label="Dream Interpretation Dictionary logo"><div className="dream-orbit-glow" /><div className="dream-orbit-ring" /><img className="dream-orbit-logo" src="/dream-brand-icon.png" alt="Dream Interpretation Dictionary" /><span className="dream-orbit-star">✦</span></div>
          </div>
        )}

        <div className="dream-main-grid grid gap-6 lg:grid-cols-[1.2fr_0.8fr]">
          <section className="dream-entry-column space-y-6">
            <form
              id="dream-entry"
              onSubmit={handleInterpret}
              className="dream-entry-card rounded-3xl border border-white/10 bg-slate-950/70 p-5 shadow-2xl shadow-black/30 backdrop-blur"
              aria-busy={isInterpreting}
            >
              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium text-slate-200" htmlFor="dream-description">Describe your dream in as much detail as you can remember.</label>
                <label className="mt-2 text-sm font-medium text-slate-200" htmlFor="dream-date">Date of dream <span className="font-normal text-slate-400">(optional)</span></label>
                <input id="dream-date" type="date" value={dreamDate} onChange={(event) => setDreamDate(event.target.value)} aria-label="Date of dream (optional)" className="rounded-2xl border border-white/80 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-300 focus:ring-4 focus:ring-cyan-300/20" />
                <button type="button" onClick={() => speech.toggle(dream)} disabled={!speech.isSupported} className={`voice-input-button ${speech.isListening ? 'is-listening' : ''}`} aria-pressed={speech.isListening}>
                  <span className="voice-input-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="9" y="2" width="6" height="12" rx="3" />
                      <path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8" />
                    </svg>
                  </span>
                  {speech.isListening ? 'Listening… tap to stop' : 'Talk to text'}
                </button>
                {!speech.isSupported ? <span className="text-xs text-amber-200">Voice input is not supported in this browser. Use Chrome or Edge on desktop.</span> : null}
                {speech.errorMessage ? <span className="text-xs text-rose-200" role="alert">{speech.errorMessage}</span> : null}
                <textarea
                  id="dream-description"
                  value={dream}
                  onChange={(event) => handleDreamChange(event.target.value)}
                  rows={8}
                  placeholder="I had a dream about..."
                  className="dream-entry-field w-full rounded-3xl border border-white/80 bg-white px-4 py-4 text-sm leading-6 text-slate-900 shadow-lg shadow-black/20 outline-none transition placeholder:text-slate-400 focus:border-fuchsia-400/60"
                />
                <span className="text-xs text-slate-400">Unfinished dreams are saved on this device and restored after sign-in. On shared devices, other browser users may access the draft.</span>
                {draftWarning ? <span role="alert" className="text-xs text-amber-300">Local saving is blocked. Copy your dream before leaving this page.</span> : null}
                <span className="text-xs text-slate-500">Include what happened, who was there, and how it felt.</span>
                <span className="text-xs text-slate-500">
                  Our Dream AI will securely read and interpret your dream, then break down the possible meaning for you.
                </span>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={isInterpreting || !hasDreamText}
                  className="inline-flex items-center justify-center rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-400 px-5 py-3 text-sm font-semibold text-slate-950 transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isInterpreting ? 'Interpreting...' : 'GET DREAM RESULTS'}
                </button>
                <span className="text-xs text-slate-400">
                  {isPremium ? 'Premium: unlimited readings' : `${freeInterpretationsLeft} free interpretation${freeInterpretationsLeft === 1 ? '' : 's'} left`}
                </span>
              </div>

              <p className="mt-4 flex items-center gap-2 text-xs text-slate-500">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="opacity-70">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
                Private by default — never sold or used to train AI models.{' '}
                <a href="/privacy" className="underline underline-offset-2">
                  Privacy policy
                </a>
              </p>
            </form>

            <div className="dream-reading-grid grid gap-6 md:grid-cols-2">
              <article className="dream-reading-card rounded-3xl border border-white/10 bg-white/5 p-5" aria-live="polite">
                <p className="text-sm uppercase tracking-[0.28em] text-slate-400">Dream results</p>
                <h2 className="mt-3 font-display text-2xl text-white">
                  {isInterpreting ? 'Reading your dream...' : liveTitle || 'Your dream interpretation will show here'}
                </h2>
                {isInterpreting ? (
                  <div className="mt-4 flex items-center gap-2 text-xs uppercase tracking-[0.3em] text-cyan-200">
                    <span className="inline-flex h-2.5 w-2.5 animate-pulse rounded-full bg-cyan-300" />
                    <span className="inline-flex h-2.5 w-2.5 animate-pulse rounded-full bg-fuchsia-300 [animation-delay:150ms]" />
                    <span className="inline-flex h-2.5 w-2.5 animate-pulse rounded-full bg-white/80 [animation-delay:300ms]" />
                    <span>Reading in progress</span>
                  </div>
                ) : null}
                <p className="mt-4 text-sm leading-7 text-slate-300">
                  {isInterpreting
                    ? 'We are translating the symbols and emotional tone into a reading now...'
                    : displayedInterpretation || 'Describe your dream, then select Interpret dream for your full reading.'}
                </p>

                {hasFreshReading ? (
                  <div className="mt-5 flex flex-wrap items-center gap-3 border-y border-white/10 py-3">
                    <button type="button" onClick={toggleReadAloud} disabled={isLoadingVoice} className="inline-flex items-center gap-2 rounded-full border border-cyan-300/30 bg-cyan-400/10 px-4 py-2.5 text-sm font-semibold text-cyan-100 transition hover:bg-cyan-400/20 disabled:opacity-60">
                      <span aria-hidden="true">{isReadingAloud ? 'Ⅱ' : '▶'}</span>
                      {isLoadingVoice ? 'Preparing voice…' : isReadingAloud ? 'Pause reading' : 'Read aloud'}
                    </button>
                    <span className="text-xs text-slate-500">A calm, slower voice for quiet reflection</span>
                    {voiceError ? <span className="w-full text-xs text-rose-200" role="alert">{voiceError}</span> : null}
                  </div>
                ) : null}

                {interpretationError ? (
                  <p className="mt-4 rounded-2xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm leading-6 text-rose-100">
                    {interpretationError}
                  </p>
                ) : null}

                {hasFreshReading ? (
                  <section className="mt-6 border-t border-white/10 pt-5" aria-label="Save this reading">
                    <p className="text-sm font-semibold text-white">Add it to your Dream Vault?</p>
                    <p className="mt-1 text-xs leading-5 text-slate-400">
                      These details are optional and only help you find this dream later.
                    </p>

                    <div className="mt-4 grid gap-4">
                      <label className="flex flex-col gap-2">
                        <span className="text-sm font-medium text-slate-200">Dream title (optional)</span>
                        <input
                          value={title}
                          onChange={(event) => setTitle(event.target.value)}
                          className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-white outline-none transition focus:border-fuchsia-400/60 focus:bg-white/10"
                        />
                      </label>

                      <label className="flex flex-col gap-2">
                        <span className="text-sm font-medium text-slate-200">Dream book notes (optional)</span>
                        <textarea
                          value={dreamBookNotes}
                          onChange={(event) => setDreamBookNotes(event.target.value)}
                          rows={3}
                          className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm leading-6 text-white outline-none transition focus:border-cyan-400/60 focus:bg-white/10"
                          placeholder="Add symbols, book references, or anything you want to remember."
                        />
                      </label>

                      <button
                        type="button"
                        onClick={handleSave}
                        className="inline-flex items-center justify-center rounded-full border border-white/15 bg-white/10 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/15"
                      >
                        Add to Dream Vault
                      </button>
                    </div>
                  </section>
                ) : null}
              
                {hasFreshReading && followUpQuestions.length > 0 ? (
                  <section className="mt-6 border-t border-white/10 pt-5" aria-label="Go deeper">
                    <p className="text-sm font-semibold text-white">Go deeper &mdash; choose a question</p>
                    <p className="mt-1 text-xs leading-5 text-slate-400">
                      Pick one of your reading&apos;s reflection questions for a focused follow-up.
                    </p>
                    <div className="mt-4 space-y-3">
                      {followUpQuestions.map((question) => (
                        <div key={question} className="rounded-2xl border border-white/10 bg-white/5">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveQuestion(activeQuestion === question ? null : question);
                              setFollowUpError('');
                            }}
                            aria-expanded={activeQuestion === question}
                            className="w-full px-4 py-3 text-left text-sm leading-6 text-white transition hover:text-cyan-100"
                          >
                            {question}
                          </button>
                          {activeQuestion === question ? (
                            <div className="px-4 pb-4">
                              <label className="flex flex-col gap-2">
                                <span className="text-xs text-slate-400">Your answer (optional)</span>
                                <textarea
                                  value={followUpAnswer}
                                  onChange={(event) => setFollowUpAnswer(event.target.value)}
                                  rows={2}
                                  placeholder="What comes to mind?"
                                  className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm leading-6 text-white outline-none transition focus:border-fuchsia-400/60 focus:bg-white/10"
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() => submitFollowUp(question)}
                                disabled={isFollowUpLoading}
                                className="mt-3 inline-flex items-center justify-center rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-400 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:scale-[1.01] disabled:opacity-60"
                              >
                                {isFollowUpLoading ? 'Reading…' : 'Get deeper reading'}
                              </button>
                              {followUpError ? (
                                <p className="mt-2 text-xs leading-5 text-rose-200" role="alert">{followUpError}</p>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

                {hasFreshReading && followUps.length > 0 ? (
                  <section className="mt-6 space-y-4" aria-label="Follow-up readings">
                    {followUps.map((followUp, index) => (
                      <article
                        key={`${index}-${followUp.question.slice(0, 24)}`}
                        className="rounded-2xl border border-fuchsia-400/20 bg-fuchsia-500/5 p-4"
                      >
                        <p className="text-[11px] font-semibold uppercase tracking-[0.25em] text-fuchsia-300">Going deeper</p>
                        <h3 className="mt-2 text-sm font-semibold leading-6 text-white">{followUp.question}</h3>
                        {followUp.answer ? (
                          <p className="mt-2 text-xs italic leading-5 text-slate-400">Your answer: {followUp.answer}</p>
                        ) : null}
                        <p className="mt-3 text-sm leading-7 text-slate-300">{followUp.reading}</p>
                      </article>
                    ))}
                  </section>
                ) : null}
</article>

              <article className="rounded-3xl border border-white/10 bg-gradient-to-br from-fuchsia-500/10 to-cyan-400/10 p-5">
                <p className="text-sm uppercase tracking-[0.28em] text-slate-300">Premium</p>
                <h2 className="mt-3 font-display text-2xl text-white">Unlimited interpretations</h2>
                <ul className="mt-4 space-y-2 text-sm leading-6 text-slate-200">
                  <li>- Start with {FREE_INTERPRETATION_LIMIT} personalized readings, free.</li>
                  <li>- From $3.99/week, or save with monthly or annual.</li>
                  <li>- Manage or cancel securely through Stripe.</li>
                </ul>
                <button
                  type="button"
                  onClick={() => openBillingRoute(isPremium ? '/api/portal' : '/api/checkout', 'weekly')}
                  disabled={isStartingCheckout || isCheckingAccess || accessVerificationFailed || (!isPremium && !paymentsEnabled)}
                  className="mt-5 inline-flex items-center justify-center rounded-full bg-white px-5 py-3 text-sm font-semibold text-slate-950 transition hover:scale-[1.01] disabled:opacity-60"
                >
                  {isCheckingAccess
                    ? 'Checking membership...'
                    : isStartingCheckout && checkoutPlan === 'weekly'
                    ? 'Opening secure billing...'
                    : isPremium
                      ? 'Manage subscription'
                      : paymentsEnabled
                        ? 'Unlock unlimited readings'
                        : 'Unlock unlimited readings'}
                </button>
                <a href="#premium" className="mt-3 block text-center text-xs text-slate-300 underline underline-offset-2">
                  See all plans (weekly, monthly, annual)
                </a>
              </article>
            </div>
          </section>

          <aside className="dream-vault-column space-y-6">
            <section id="dream-vault" className="dream-vault-card rounded-3xl border border-white/10 bg-slate-950/75 p-5 shadow-2xl shadow-black/20 backdrop-blur">
              <div className="vault-access-badge mb-5 flex items-center gap-3 rounded-2xl border border-white/20 bg-white/5 px-4 py-3">
                <span className="vault-access-icon" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><path d="M7 12.5h18v13H7zM10 12.5V9a6 6 0 0 1 12 0v3.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/><path d="M16 17v4m-2-2h4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/></svg></span>
                <span className="text-sm font-semibold tracking-wide text-white">User Private Vault Access</span>
              </div>
              <button type="button" onClick={member ? handleSignOut : handleSignIn} disabled={isSigningIn} className="vault-login-button mb-5 w-full rounded-full border border-white/25 px-4 py-3 text-sm font-bold text-white transition disabled:opacity-60">{member ? 'Sign out of your private vault' : isSigningIn ? 'Connecting…' : 'Sign in to your private vault'}</button>
              {accountError ? <p className="mb-5 rounded-2xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm leading-6 text-rose-100" role="alert">{accountError}</p> : null}
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-sm uppercase tracking-[0.28em] text-slate-400">Saved dreams</p>
                  <h2 className="mt-2 font-display text-2xl text-white">Your vault</h2>
                </div>
                <div className="rounded-full bg-white/10 px-3 py-1 text-xs text-slate-200">
                  {member ? (isCloudSyncing ? 'Syncing...' : 'Cloud synced') : `${freeSlotsLeft} free saves remaining`}
                </div>
              </div>

              <div className="hidden">
                {member ? (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-sm font-semibold text-white">Your Vault is protected</p>
                      <p className="mt-1 break-all text-xs text-slate-300">Signed in as {member.email}</p>
                    </div>
                    <button type="button" onClick={handleSignOut} className="rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-white hover:bg-white/10">
                      Sign out
                    </button>
                  </div>
                ) : (
                  <div>
                    <p className="text-sm font-semibold text-white">Keep your dreams on every device</p>
                    <p className="mt-1 text-xs leading-5 text-slate-300">Sign in before upgrading so your membership and private Dream Vault stay connected.</p>
                    <button type="button" onClick={handleSignIn} disabled={isSigningIn} className="mt-3 inline-flex items-center justify-center rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-slate-950 disabled:opacity-60">
                      {isSigningIn ? 'Connecting...' : 'Continue with Google'}
                    </button>
                  </div>
                )}
                {accountError ? <p className="mt-3 text-xs leading-5 text-rose-200">{accountError}</p> : null}
              </div>

              <div className="mt-4 space-y-3">
                {orderedVault.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-white/15 px-4 py-6 text-center">
                    <p className="text-sm text-slate-300">No vault entries yet. Save your first dream to begin tracking patterns.</p>
                  </div>
                ) : (
                  orderedVault.map((entry) => (
                    <article
                      key={entry.id}
                      className={`rounded-2xl border px-4 py-4 transition ${
                        selectedId === entry.id
                          ? 'border-fuchsia-400/60 bg-fuchsia-500/10'
                          : 'border-white/10 bg-white/5'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h3 className="font-semibold text-white">{entry.title}</h3>
                          <p className="mt-1 text-xs uppercase tracking-[0.25em] text-slate-400">
                            {entry.dreamDate
                              ? new Date(`${entry.dreamDate}T12:00:00`).toLocaleDateString()
                              : new Date(entry.createdAt).toLocaleDateString()}
                          </p>
                        </div>
                        {entry.starred ? <span className="text-xs text-cyan-300">Starred</span> : null}
                      </div>
                      <p className="mt-3 line-clamp-3 text-sm leading-6 text-slate-300">{entry.interpretation}</p>

                      {(
                        <label className="mt-3 flex items-center gap-2 text-xs text-slate-400">
                          Dream date
                          <input
                            type="date"
                            value={entry.dreamDate ?? ''}
                            onChange={(event) => moveReadingDate(entry.id, event.target.value)}
                            aria-label={`Move the date of ${entry.title}`}
                            className="rounded-xl border border-white/15 bg-white/5 px-2 py-1 text-xs text-white"
                          />
                        </label>
                      )}

                      <div className="mt-4 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => handleLoad(entry)}
                          className="rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-white"
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleStar(entry.id)}
                          className="rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-white"
                        >
                          {entry.starred ? 'Unstar' : 'Star'}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeEntry(entry.id)}
                          className="rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-white"
                        >
                          Delete
                        </button>
                      </div>
                    </article>
                  ))
                )}
              </div>

              {!member ? <DreamCalendar entries={orderedVault} onSelect={chooseCalendarDate} /> : null}

              {patternInsight ? (
                <div className="mt-5 rounded-2xl border border-fuchsia-400/20 bg-fuchsia-500/5 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-sm font-semibold text-white">What's been showing up</h3>
                    <span className="text-[10px] uppercase tracking-[0.2em] text-slate-400">
                      {patternInsight.totalDreams} dreams
                    </span>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {patternInsight.ranked.slice(0, 4).map(([label, count]) => (
                      <span
                        key={label}
                        className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-300"
                      >
                        <span className="flex h-4 w-4 items-center justify-center rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-400 text-[10px] font-bold text-slate-950">
                          {count}
                        </span>
                        {label}
                      </span>
                    ))}
                  </div>
                  {!isPremium ? (
                    <p className="mt-3 flex items-center gap-2 text-xs text-slate-500">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                        <rect x="4" y="10" width="16" height="10" rx="2" />
                        <path d="M8 10V7a4 4 0 0 1 8 0v3" />
                      </svg>
                      Full symbol history and trend charts unlock with premium
                    </p>
                  ) : null}
                </div>
              ) : null}
            </section>

            <section className="dream-affiliate-section space-y-4">
              <p className="text-sm uppercase tracking-[0.28em] text-slate-400">Helpful picks</p>
              <div className="grid gap-4">
                <p className="text-sm leading-6 text-slate-400">Sponsored resources may earn us a commission at no extra cost to you.</p>
                {partnerLinks.slice(0, 3).map((item) => (
                  <a
                    key={item.href}
                    href={item.href}
                    target="_blank"
                    rel="sponsored noopener noreferrer"
                    onClick={() =>
                      trackEvent('affiliate_click', {
                        partner: item.label,
                        offer: item.title,
                      })
                    }
                    className="group mx-auto block w-full max-w-md overflow-hidden rounded-[1.5rem] border border-white/10 bg-white/5 shadow-2xl shadow-black/20 backdrop-blur transition duration-300 hover:-translate-y-1 hover:border-white/20"
                  >
                    <div className="relative isolate overflow-hidden">
                      <div className={`absolute inset-0 bg-gradient-to-br ${item.gradient} opacity-90`} />
                      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(255,255,255,0.22),transparent_35%),radial-gradient(circle_at_bottom_left,rgba(255,255,255,0.12),transparent_35%)]" />
                      <div className="relative space-y-3 p-3 sm:p-4">
                        <div className="flex items-center justify-between gap-3">
                          <span className="inline-flex items-center rounded-full border border-white/20 bg-black/15 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.3em] text-white/90">
                            Sponsored
                          </span>
                          <span className="inline-flex items-center rounded-full bg-white/10 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.28em] text-white/90">
                            {item.meta ?? item.label}
                          </span>
                        </div>

                        <div className="grid gap-3 sm:grid-cols-[112px_1fr]">
                          <div className="relative h-24 overflow-hidden rounded-2xl border border-white/15 bg-black/20 shadow-[0_20px_40px_rgba(0,0,0,0.28)] sm:h-28">
                            {item.imageSrc ? (
                              <img
                                src={item.imageSrc}
                                alt={item.imageAlt ?? item.title}
                                loading="lazy"
                                decoding="async"
                                className="h-full w-full object-cover object-center transition duration-500 group-hover:scale-[1.03]"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center">
                                <div className="flex h-20 w-20 items-center justify-center rounded-[1.4rem] border border-white/15 bg-white/10 text-3xl font-black tracking-[0.2em] text-white shadow-[0_18px_34px_rgba(0,0,0,0.25)]">
                                  <span className="drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]">{item.thumbnail}</span>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                          <div className="max-w-xl">
                            <p className="text-[10px] uppercase tracking-[0.3em] text-white/75">{item.label}</p>
                            <h3 className="mt-2 font-display text-xl text-white sm:text-2xl">{item.title}</h3>
                            <p className="mt-2 text-sm leading-5 text-white/85">
                              {item.description}
                            </p>
                          </div>

                          <div className="inline-flex items-center justify-center rounded-full border border-white/20 bg-white px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-black/10 transition group-hover:translate-x-0.5">
                            {item.buttonLabel}
                          </div>
                        </div>
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            </section>
          </aside>
        </div>

        <section id="how-it-works" className="dream-steps grid gap-6 lg:grid-cols-3">
          <article className="rounded-3xl border border-white/50 bg-white/75 p-6 shadow-xl shadow-indigo-950/10">
            <p className="step-label text-xs font-bold uppercase tracking-[0.25em] text-teal-700"><span>Step</span> <strong>1</strong></p>
            <h2 className="mt-3 font-display text-2xl font-bold text-slate-950">Describe what you remember</h2>
            <p className="mt-3 leading-7 text-slate-700">Write the setting, people, actions, objects, and emotions that stood out. Personal context matters more than finding one universal definition.</p>
          </article>
          <article className="rounded-3xl border border-white/50 bg-white/75 p-6 shadow-xl shadow-indigo-950/10">
            <p className="step-label text-xs font-bold uppercase tracking-[0.25em] text-teal-700"><span>Step</span> <strong>2</strong></p>
            <h2 className="mt-3 font-display text-2xl font-bold text-slate-950">Explore possible meanings</h2>
            <p className="mt-3 leading-7 text-slate-700">Your reading connects common symbolic themes with the emotional tone of your dream. It offers possibilities for reflection—not predictions or diagnoses.</p>
          </article>
          <article className="rounded-3xl border border-white/50 bg-white/75 p-6 shadow-xl shadow-indigo-950/10">
            <p className="step-label text-xs font-bold uppercase tracking-[0.25em] text-teal-700"><span>Step</span> <strong>3</strong></p>
            <h2 className="mt-3 font-display text-2xl font-bold text-slate-950">Save only if you want</h2>
            <p className="mt-3 leading-7 text-slate-700">After the reading, add an optional title or note and keep it in your private Dream Vault. Sign in to keep saved dreams available across devices.</p>
          </article>
        </section>

        <section className="rounded-3xl border border-white/50 bg-white/75 p-6 shadow-xl shadow-indigo-950/10 sm:p-8" aria-labelledby="sleep-preview-title">
          <div className="grid gap-6 md:grid-cols-[1fr_1.2fr] md:items-center">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.25em] text-teal-700">Wind down</p>
              <h2 id="sleep-preview-title" className="mt-3 font-display text-2xl font-bold text-slate-950">A sleep meditation for calmer nights</h2>
              <p className="mt-3 leading-7 text-slate-700">A slow, guided recording with soft narration and calm music to help you settle before bed and prepare for dreaming.</p>
              <p className="mt-4 flex flex-wrap gap-4 text-sm font-semibold">
                <a href="/sleep-meditation" className="text-teal-700 underline underline-offset-4">Read the full guide &rarr;</a>
                <a href="https://www.youtube.com/watch?v=ZAJNFDQoSiE" target="_blank" rel="noopener noreferrer" className="text-teal-700 underline underline-offset-4">Watch on YouTube &rarr;</a>
              </p>
            </div>
            <div className="relative aspect-video overflow-hidden rounded-2xl bg-slate-950">
              <iframe className="absolute inset-0 h-full w-full border-0" src="https://www.youtube-nocookie.com/embed/ZAJNFDQoSiE" title="Deep Stress Relief Sleep Meditation" loading="lazy" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture" allowFullScreen></iframe>
            </div>
          </div>
        </section>

        <section id="premium" className="dream-pricing-section" style={{ marginTop: '3.5rem' }} aria-label="Pricing options">
          <div className="mb-5 text-center"><p className="text-xs font-bold uppercase tracking-[0.3em] text-cyan-300">Keep track of your dreams</p><h2 className="mt-2 font-display text-3xl font-bold text-white">Start understanding your dreams</h2></div>

          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {(Object.keys(PLAN_DETAILS) as PlanId[]).map((planId) => {
              const plan = PLAN_DETAILS[planId];
              const isFeatured = planId === 'weekly';
              return (
                <div
                  key={planId}
                  className={`relative flex flex-col rounded-3xl border p-6 ${
                    isFeatured
                      ? 'border-fuchsia-400/60 bg-gradient-to-br from-fuchsia-500/10 to-cyan-400/10'
                      : 'border-slate-900/10 bg-white'
                  }`}
                >
                  {isFeatured ? (
                    <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-400 px-4 py-2 text-xs font-bold uppercase tracking-wide text-slate-950 shadow-lg shadow-fuchsia-500/30">
                      Most popular
                    </span>
                  ) : null}
                  <p className="text-xs font-semibold uppercase tracking-[0.15em] text-slate-500">{plan.label}</p>
                  <p className={`mt-3 text-sm text-slate-400 line-through ${plan.was ? '' : 'invisible'}`} aria-hidden={!plan.was}>
                    {plan.was ?? plan.price}
                  </p>
                  <p className="font-display text-3xl font-bold text-slate-950">
                    {plan.price} <span className="text-sm font-normal text-slate-500">{plan.cadence}</span>
                  </p>
                  {plan.save ? <p className="mt-1 text-xs font-semibold text-teal-600">{plan.save}</p> : null}
                  <p className="mb-5 mt-3 text-sm leading-6 text-slate-300">Unlimited interpretations, private Dream Vault saves, and recurring pattern insights.</p>
                  <button
                    type="button"
                    onClick={() => openBillingRoute(isPremium ? '/api/portal' : '/api/checkout', planId)}
                    disabled={isStartingCheckout || (!isPremium && !paymentsEnabled)}
                    className="plan-cta mt-auto w-full rounded-full bg-white px-5 py-3 text-sm font-semibold text-slate-950 transition hover:scale-[1.01] disabled:opacity-60"
                  >
                    {isStartingCheckout && checkoutPlan === planId
                      ? 'Opening secure billing...'
                      : isPremium
                        ? 'Manage subscription'
                        : `Start ${plan.label.toLowerCase()}`}
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        <section className="dream-newsletter rounded-[2rem] border border-cyan-300/25 bg-gradient-to-r from-cyan-500/10 via-indigo-500/15 to-fuchsia-500/15 p-6 shadow-2xl sm:p-8">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between"><div><p className="text-xs font-bold uppercase tracking-[0.28em] text-cyan-300">Stay connected</p><h2 className="mt-2 font-display text-2xl font-bold text-white">Get the next dream insight</h2><p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">Join the Dream Vault list for new dream prompts, lucid-dreaming tips, feature announcements, and simple ways to understand your nighttime patterns.</p></div><form onSubmit={handleNewsletterSubmit} className="flex w-full max-w-xl flex-col gap-3 sm:flex-row"><label className="sr-only" htmlFor="newsletter-email">Email address</label><input id="newsletter-email" type="email" required value={newsletterEmail} onChange={(event) => setNewsletterEmail(event.target.value)} placeholder="Your email address" className="newsletter-input min-w-0 flex-1 rounded-full border border-white/20 bg-white px-5 py-3 text-sm text-slate-900 outline-none placeholder:text-slate-500 focus:border-cyan-300" /><button type="submit" disabled={isJoiningNewsletter} className="newsletter-button rounded-full bg-gradient-to-r from-cyan-300 to-fuchsia-400 px-6 py-3 text-sm font-bold text-slate-950 transition hover:scale-[1.02] disabled:opacity-60">{isJoiningNewsletter ? 'JOINING…' : 'GET DREAM UPDATES'}</button></form></div>{newsletterStatus ? <p className="mt-4 text-sm font-semibold text-cyan-200" aria-live="polite">{newsletterStatus}</p> : null}
        </section>

        <section className="rounded-[2rem] border border-white/50 bg-white/75 p-6 shadow-xl shadow-indigo-950/10 sm:p-8">
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-violet-700">A better way to use a dream dictionary</p>
          <h2 className="mt-3 max-w-3xl font-display text-3xl font-bold text-slate-950">Symbols are starting points, not fixed answers.</h2>
          <div className="mt-5 grid gap-5 text-base leading-7 text-slate-700 md:grid-cols-2"><p>Water might feel peaceful to one person and threatening to another. A house could represent safety, identity, family history, or simply a recent memory. A useful interpretation considers what happened, how you felt, and what the symbol means in your own life.</p><p>Reviewing dreams over time can reveal repeated places, emotions, and choices. Your journal helps you compare those patterns without claiming that dreams predict the future. Treat every reading as an invitation to reflect and keep what genuinely fits.</p></div>
        </section>

        <section className="bottom-affiliate-section space-y-4" aria-labelledby="bottom-affiliate-title">
          <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="bottom-affiliate-title" className="font-display text-2xl font-bold uppercase tracking-[0.12em] text-cyan-200">✦ Featured sleep support suggested for you</h2><span className="rounded-full bg-gradient-to-r from-cyan-300 to-fuchsia-400 px-3 py-1 text-[10px] font-black uppercase tracking-[0.2em] text-slate-950">Featured sale</span></div>
          <p className="text-sm leading-6 text-slate-400">Sponsored resources may earn us a commission at no extra cost to you.</p>
          <div className="bottom-affiliate-list">{partnerLinks.slice(0, 3).map((item) => <a key={item.href} href={item.href} target="_blank" rel="sponsored noopener noreferrer" onClick={() => trackEvent('affiliate_click', { partner: item.label, offer: item.title })} className="bottom-affiliate-card"><span className={`bottom-affiliate-thumb bg-gradient-to-br ${item.gradient}`}>{item.imageSrc ? <img src={item.imageSrc} alt="" loading="lazy" /> : item.thumbnail}</span><span className="min-w-0"><span className="block text-[10px] uppercase tracking-[0.2em] text-cyan-200">{item.label}</span><strong className="mt-1 block truncate text-base text-white">{item.title}</strong></span><span className="bottom-affiliate-action">{item.buttonLabel} →</span></a>)}</div>
        </section>

        <section className="rounded-[2rem] border border-white/10 bg-white/5 p-6 shadow-xl shadow-indigo-950/10 sm:p-8" aria-labelledby="sample-reading-title">
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-cyan-300">See what you get</p>
          <h2 id="sample-reading-title" className="mt-3 font-display text-3xl font-bold text-white">See an example reading</h2>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-400">This is a sample only — an illustration of the reading style, not a reading of your dream.</p>
          <details className="mt-5 rounded-2xl border border-white/10 bg-slate-950/60 px-5 py-4">
            <summary className="cursor-pointer text-sm font-semibold text-white">Show the example</summary>
            <div className="mt-4 space-y-3 text-sm leading-7 text-slate-300">
              <p className="rounded-xl bg-white/5 px-4 py-3 italic text-slate-200">&ldquo;I was flying over my childhood neighborhood, but the houses kept shifting and I couldn&apos;t find my way home.&rdquo;</p>
              <p><strong className="text-white">Example reading:</strong> Flying often reflects a wish for freedom or a new perspective — rising above something that has felt confining. The shifting houses and the missing way home can point to a life transition: something familiar no longer looks the way you remember it. Together, this dream may be asking what &ldquo;home&rdquo; means to you right now, and which parts of your past still feel like solid ground.</p>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Sample only — your reading is personalized to your dream.</p>
            </div>
          </details>
        </section>

        <section className="rounded-[2rem] border border-white/10 bg-white/5 p-6 shadow-xl shadow-indigo-950/10 sm:p-8" aria-labelledby="faq-title">
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-cyan-300">Good to know</p>
          <h2 id="faq-title" className="mt-3 font-display text-3xl font-bold text-white">Frequently asked questions</h2>
          <div className="mt-5 space-y-3">
            <details className="rounded-2xl border border-white/10 bg-slate-950/60 px-5 py-4">
              <summary className="cursor-pointer text-sm font-semibold text-white">Is my dream private?</summary>
              <p className="mt-3 text-sm leading-7 text-slate-300">Yes. Your dreams are private by default — they are never sold and never used to train AI models. Save entries to your Dream Vault, and sign in to keep them synced across your devices.</p>
            </details>
            <details className="rounded-2xl border border-white/10 bg-slate-950/60 px-5 py-4">
              <summary className="cursor-pointer text-sm font-semibold text-white">How does the AI interpretation work?</summary>
              <p className="mt-3 text-sm leading-7 text-slate-300">Describe your dream in your own words, and the Dream AI connects its symbols, emotions, and context into a personalized reading with possible meanings and reflection questions.</p>
            </details>
            <details className="rounded-2xl border border-white/10 bg-slate-950/60 px-5 py-4">
              <summary className="cursor-pointer text-sm font-semibold text-white">Does it predict the future?</summary>
              <p className="mt-3 text-sm leading-7 text-slate-300">No. Readings are for reflection and entertainment — they offer possibilities to consider, not predictions or diagnoses.</p>
            </details>
            <details className="rounded-2xl border border-white/10 bg-slate-950/60 px-5 py-4">
              <summary className="cursor-pointer text-sm font-semibold text-white">Can I cancel my subscription anytime?</summary>
              <p className="mt-3 text-sm leading-7 text-slate-300">Yes. You can manage or cancel your subscription anytime through our secure Stripe billing portal — no phone calls, no hoops.</p>
            </details>
            <details className="rounded-2xl border border-white/10 bg-slate-950/60 px-5 py-4">
              <summary className="cursor-pointer text-sm font-semibold text-white">Do I need an account to get a reading?</summary>
              <p className="mt-3 text-sm leading-7 text-slate-300">No. You can get readings right away — your first three are free. A free account is only needed if you want your Dream Vault synced across devices.</p>
            </details>
          </div>
        </section>

        <section className="rounded-[2rem] border border-white/10 bg-white/5 p-6 shadow-xl shadow-indigo-950/10 sm:p-8" aria-labelledby="symbols-title">
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-cyan-300">Dream dictionary</p>
          <h2 id="symbols-title" className="mt-3 font-display text-3xl font-bold text-white">Explore common dream symbols</h2>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-400">Look up what the images in your dreams might mean — then get a personalized reading for your own dream.</p>
          <div className="mt-5 flex flex-wrap gap-2">
            {['Water', 'Flying', 'Teeth', 'House', 'Snake', 'Being chased'].map((symbol) => (
              <a key={symbol} href="/dream-symbols" className="rounded-full border border-cyan-300/25 bg-cyan-400/10 px-4 py-2 text-sm font-medium text-cyan-100 transition hover:bg-cyan-400/20">{symbol}</a>
            ))}
          </div>
          <a href="/dream-terms" className="mt-4 inline-block text-sm font-semibold text-cyan-200 underline underline-offset-4">Browse all dream terms &rarr;</a>
        </section>

        <footer className="flex flex-col gap-4 border-t border-slate-900/10 py-8 text-sm text-slate-600 sm:flex-row sm:items-center sm:justify-between"><p>© 2026 Dream Interpretation Dictionary. For reflection and entertainment—not professional advice.</p><nav className="flex flex-wrap gap-4" aria-label="Footer navigation"><a href="/about">About</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/editorial-policy">Editorial policy</a><a href="/contact">Contact</a><a href="https://www.youtube.com/@DreamInterpretationDictionary" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5" aria-label="Dream Interpretation Dictionary on YouTube"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.5 3.55 12 3.55 12 3.55s-7.5 0-9.38.5A3.02 3.02 0 0 0 .5 6.19C0 8.07 0 12 0 12s0 3.93.5 5.81a3.02 3.02 0 0 0 2.12 2.14c1.88.5 9.38.5 9.38.5s7.5 0 9.38-.5a3.02 3.02 0 0 0 2.12-2.14C24 15.93 24 12 24 12s0-3.93-.5-5.81zM9.55 15.57V8.43L15.82 12l-6.27 3.57z"/></svg><span>YouTube</span></a></nav></footer>
      </section>

      {showPaywall ? (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/70 p-5 backdrop-blur-sm"
          onClick={(event) => {
            if (event.target === event.currentTarget) closePaywall();
          }}
        >
          <div className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-3xl border border-white/10 bg-slate-950 p-8">
            <button
              type="button"
              onClick={closePaywall}
              aria-label="Close"
              className="absolute right-4 top-4 flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-slate-300 hover:bg-white/20"
            >
              ✕
            </button>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-300">Your free reads are used up</p>
            <h3 className="mt-3 font-display text-xl font-bold leading-snug text-white">
              Keep exploring what your dreams are telling you
            </h3>
            <p className="mt-3 text-sm leading-6 text-slate-300">
              You've used all {FREE_INTERPRETATION_LIMIT} free interpretations. Subscribe to keep interpreting — unlimited
              readings, unlimited saves, and full pattern insights in your Dream Vault.
            </p>

            <div className="mt-4 flex items-center gap-2 rounded-xl border border-orange-400/25 bg-orange-500/10 px-3 py-2 text-xs text-orange-200">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <circle cx="12" cy="12" r="10" />
                <path d="M12 6v6l4 2" />
              </svg>
              Introductory pricing — available while this offer lasts
            </div>

            <div className="mt-5 rounded-2xl border border-fuchsia-400/30 bg-gradient-to-br from-fuchsia-500/15 to-cyan-400/10 p-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-white">Unlimited interpretations — $3.99/week</span>
              </div>
              <p className="mt-1 text-xs text-slate-300">No more counting your reads. Cancel anytime.</p>
            </div>

            <button
              type="button"
              onClick={() => openBillingRoute('/api/checkout', 'weekly')}
              disabled={isStartingCheckout}
              className="mt-4 w-full rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-400 px-5 py-3 text-sm font-bold text-slate-950 transition hover:scale-[1.01] disabled:opacity-60"
            >
              {isStartingCheckout && checkoutPlan === 'weekly' ? 'Opening secure billing...' : 'Get unlimited access'}
            </button>
            <a
              href="#premium"
              onClick={closePaywall}
              className="mt-3 block text-center text-xs text-slate-400 underline underline-offset-2"
            >
              Or see monthly &amp; annual plans
            </a>
            <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-slate-500">
              <span className="text-amber-400" aria-hidden="true">★★★★★</span> Premium support for your dream practice
            </p>
          </div>
        </div>
      ) : null}
    </main>
  );
}
