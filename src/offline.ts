// « Pour la route » : téléchargement des prochains épisodes dans Cache Storage.
// Le téléchargement d'un MP3 externe n'est possible que si l'hébergeur autorise le CORS ;
// sinon l'épisode reste en streaming seul, et le podcast est noté comme bloquant.
import { get, set } from 'idb-keyval'
import { useSyncExternalStore } from 'react'
import type { Episode } from './types'

const CACHE = 'audio-hors-ligne'
const BASE = import.meta.env.BASE_URL

type Meta = { taille: number; date: number; podcastId: string }
type Etat = {
  telecharges: Record<string, Meta>
  bloques: Record<string, string> // podcastId → hôte audio qui refuse le CORS
  enCours: { fait: number; total: number; episode?: string } | null
}

let etat: Etat = { telecharges: {}, bloques: {}, enCours: null }
const abonnes = new Set<() => void>()
function maj(p: Partial<Etat>) {
  etat = { ...etat, ...p }
  abonnes.forEach((f) => f())
}

export const urlLocale = (id: string) => `${BASE}audio-hors-ligne/${id}`
export const estTelecharge = (id: string) => id in etat.telecharges

export async function initHorsLigne() {
  const [meta, bloques] = await Promise.all([get<Record<string, Meta>>('hors-ligne'), get<Record<string, string>>('cors-bloques')])
  // On ne garde que ce qui est réellement dans le cache (iOS a pu le vider).
  const telecharges: Record<string, Meta> = {}
  try {
    const cache = await caches.open(CACHE)
    const presents = new Set((await cache.keys()).map((r) => new URL(r.url).pathname.split('/').pop()!))
    for (const [id, m] of Object.entries(meta ?? {})) if (presents.has(id)) telecharges[id] = m
  } catch {
    /* Cache Storage indisponible */
  }
  maj({ telecharges, bloques: bloques ?? {} })
}

/** Met la vignette en cache pour qu'elle s'affiche aussi sans réseau (réponse opaque : pas besoin de CORS). */
async function garderImage(url: string | null | undefined) {
  if (!url) return
  try {
    const cache = await caches.open('vignettes')
    if (await cache.match(url)) return
    await cache.put(url, await fetch(url, { mode: 'no-cors' }))
  } catch {
    /* pas grave */
  }
}

type Resultat = 'ok' | 'cors' | 'erreur' | 'plein'

/** L'hébergeur répond-il ? Une requête « no-cors » passe même s'il interdit le téléchargement par l'app. */
async function serveurJoignable(url: string): Promise<boolean> {
  const stop = new AbortController()
  const minuterie = setTimeout(() => stop.abort(), 10_000)
  try {
    await fetch(url, { mode: 'no-cors', credentials: 'omit', signal: stop.signal })
    return true
  } catch {
    return false
  } finally {
    clearTimeout(minuterie)
    stop.abort() // on ne voulait que savoir s'il répond, pas le fichier
  }
}

async function essayer(ep: Episode, image?: string | null): Promise<Resultat> {
  let blob: Blob
  try {
    const r = await fetch(ep.audio, { mode: 'cors', credentials: 'omit' })
    if (!r.ok) return 'erreur'
    try {
      blob = await r.blob()
    } catch {
      return 'erreur' // coupure au milieu du fichier
    }
  } catch {
    // Même erreur pour un refus CORS et une coupure : c'est un refus seulement si le serveur répond autrement.
    return (await serveurJoignable(ep.audio)) ? 'cors' : 'erreur'
  }
  try {
    const cache = await caches.open(CACHE)
    await cache.put(
      urlLocale(ep.id),
      new Response(blob, {
        headers: { 'Content-Type': ep.type || blob.type || 'audio/mpeg', 'Content-Length': String(blob.size), 'Accept-Ranges': 'bytes' },
      }),
    )
  } catch (e) {
    return (e as Error)?.name === 'QuotaExceededError' ? 'plein' : 'erreur'
  }
  await garderImage(image)
  const telecharges = { ...etat.telecharges, [ep.id]: { taille: blob.size, date: Date.now(), podcastId: ep.podcastId } }
  maj({ telecharges })
  await set('hors-ligne', telecharges)
  return 'ok'
}

/**
 * Une coupure réseau est retentée une fois. Un refus aussi, tout de suite : si le réseau est revenu juste
 * après la coupure, le serveur « répond » alors qu'il n'avait rien refusé.
 */
async function telechargerUn(ep: Episode, image?: string | null): Promise<Resultat> {
  const res = await essayer(ep, image)
  if (res === 'ok' || res === 'plein') return res
  if (res === 'erreur') await new Promise((r) => setTimeout(r, 1500))
  return essayer(ep, image)
}

export type Bilan = { ok: number; dejaLa: number; cors: string[]; erreurs: number; plein: boolean }

export const telechargementEnCours = () => etat.enCours !== null

/** Télécharge les épisodes donnés (dans l'ordre), en sautant ceux déjà présents. */
export async function telecharger(episodes: Episode[], image: (e: Episode) => string | null = () => null): Promise<Bilan> {
  const bilan: Bilan = { ok: 0, dejaLa: 0, cors: [], erreurs: 0, plein: false }
  // Un même épisode peut être prévu pour les deux enfants : une seule fois.
  const uniques = [...new Map(episodes.map((e) => [e.id, e])).values()]
  const aFaire = uniques.filter((e) => {
    if (estTelecharge(e.id)) return bilan.dejaLa++, false
    return true
  })
  // Un podcast noté « bloqué » est retesté à chaque fois : l'hébergeur a pu changer.
  const bloques = { ...etat.bloques }
  const refuses = new Set<string>()
  maj({ enCours: { fait: 0, total: aFaire.length } })
  try {
    for (const [i, ep] of aFaire.entries()) {
      maj({ enCours: { fait: i, total: aFaire.length, episode: ep.titre } })
      // L'hébergeur vient de refuser un épisode de ce podcast : inutile d'insister cette fois-ci.
      if (refuses.has(ep.podcastId)) continue
      const res = await telechargerUn(ep, image(ep)).catch((): Resultat => 'erreur')
      if (res === 'ok') {
        bilan.ok++
        delete bloques[ep.podcastId]
      } else if (res === 'cors') {
        bloques[ep.podcastId] = new URL(ep.audio).hostname
        refuses.add(ep.podcastId)
      } else if (res === 'plein') {
        bilan.plein = true
        break
      } else bilan.erreurs++
    }
  } finally {
    maj({ enCours: null, bloques })
    await set('cors-bloques', bloques).catch(() => {})
  }
  bilan.cors = [...refuses]
  return bilan
}

export async function supprimer(ids: string[]) {
  const cache = await caches.open(CACHE)
  await Promise.all(ids.map((id) => cache.delete(urlLocale(id))))
  const telecharges = { ...etat.telecharges }
  for (const id of ids) delete telecharges[id]
  maj({ telecharges })
  await set('hors-ligne', telecharges)
}

/** Permet de retenter les podcasts bloqués (par ex. si l'hébergeur a changé). */
export async function oublierBlocages() {
  maj({ bloques: {} })
  await set('cors-bloques', {})
}

export function useHorsLigne() {
  return useSyncExternalStore(
    (f) => (abonnes.add(f), () => abonnes.delete(f)),
    () => etat,
  )
}

export const espaceUtilise = (t: Record<string, Meta>) => Object.values(t).reduce((s, m) => s + m.taille, 0)

export async function stockagePersistant(demander = false): Promise<boolean | null> {
  if (!navigator.storage?.persisted) return null
  if (await navigator.storage.persisted()) return true
  return demander && navigator.storage.persist ? navigator.storage.persist() : false
}
