import type { Catalogue, Episode, Podcast, Suggestion } from './types'

const BASE = import.meta.env.BASE_URL

export async function chargerCatalogue(): Promise<Catalogue> {
  const r = await fetch(`${BASE}episodes.json`, { cache: 'no-cache' })
  if (!r.ok) throw new Error(`episodes.json : HTTP ${r.status}`)
  return r.json()
}

export async function chargerSuggestions(): Promise<Suggestion[]> {
  try {
    const r = await fetch(`${BASE}suggestions.json`, { cache: 'no-cache' })
    if (!r.ok) return []
    return (await r.json()).suggestions ?? []
  } catch {
    return []
  }
}

/**
 * Index pratique construit une fois par catalogue.
 * Les annonces (bandes-annonces, extraits…) restent dans `episodes`, pour qu'un épisode en cours ou en file
 * reste connu, mais n'apparaissent dans les listes que si `avecAnnonces`.
 */
export class Index {
  readonly episodes = new Map<string, Episode>()
  readonly podcasts = new Map<string, Podcast>()
  readonly parPodcast = new Map<string, Episode[]>()

  /** Épisodes à montrer, du plus récent au plus ancien. */
  readonly liste: Episode[]
  readonly catalogue: Catalogue

  constructor(catalogue: Catalogue, avecAnnonces = false) {
    this.catalogue = catalogue
    this.liste = avecAnnonces ? catalogue.episodes : catalogue.episodes.filter((e) => !e.annonce)
    for (const p of catalogue.podcasts) this.parPodcast.set(p.id, [])
    for (const e of catalogue.episodes) this.episodes.set(e.id, e)
    for (const e of this.liste) this.parPodcast.get(e.podcastId)?.push(e)
    for (const p of catalogue.podcasts) {
      const presents = new Set(this.parPodcast.get(p.id)!.map((e) => e.groupe))
      this.podcasts.set(p.id, p.groupes ? { ...p, groupes: p.groupes.filter((g) => presents.has(g.id)) } : p)
    }
  }

  image(e: Episode): string | null {
    return e.image ?? this.podcasts.get(e.podcastId)?.image ?? null
  }
}

/** Le dépôt GitHub : celui annoncé par l'Action, sinon déduit de l'adresse <compte>.github.io/<repo>/. */
export function depotGitHub(c: Catalogue): string | null {
  if (c.depot) return c.depot
  const m = location.hostname.match(/^([^.]+)\.github\.io$/)
  const repo = location.pathname.split('/').filter(Boolean)[0]
  return m && repo ? `${m[1]}/${repo}` : null
}

export function formatDuree(s: number | null | undefined): string {
  if (!s || !Number.isFinite(s)) return ''
  const m = Math.round(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`
}

/** « aujourd'hui », « hier », « 22 nov. », « 3 mars 2024 » */
export function formatDate(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const jour = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const ecart = Math.round((jour(new Date()) - jour(d)) / 86_400_000)
  if (ecart === 0) return "aujourd'hui"
  if (ecart === 1) return 'hier'
  const memeAnnee = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', ...(memeAnnee ? {} : { year: 'numeric' }) })
}

export function formatTemps(s: number): string {
  if (!Number.isFinite(s) || s < 0) s = 0
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60)
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(sec).padStart(2, '0')}`
}

export function formatOctets(n: number): string {
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} Ko`
  if (n < 1024 * 1024 * 1024) return `${Math.round(n / 1024 / 1024)} Mo`
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} Go`
}
