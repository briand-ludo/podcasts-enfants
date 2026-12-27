// Lecteur unique de l'app : un seul élément <audio>, gardé pendant toute la vie de l'app
// (sur iOS, c'est ce qui permet d'enchaîner les épisodes écran verrouillé).
import { useSyncExternalStore } from 'react'
import type { Index } from './data'
import { estTelecharge, urlLocale } from './offline'
import { modifierProfil, profil } from './store'
import type { Episode } from './types'

export type Minuteur = { type: 'minutes'; fin: number; minutes: number } | { type: 'episode' } | null

export type EtatLecteur = {
  profilId?: string
  episode?: Episode
  enLecture: boolean
  attente: boolean
  temps: number
  duree: number
  minuteur: Minuteur
  erreur?: string
}

const RECUL = 15
const CLE_JOURNAL = 'journal-lecteur'

/** Petit journal local (jamais envoyé) pour comprendre une lecture qui ne s'enchaîne pas. */
export function journal(msg: string) {
  try {
    const l = JSON.parse(localStorage.getItem(CLE_JOURNAL) ?? '[]') as { t: number; m: string }[]
    l.push({ t: Date.now(), m: msg })
    localStorage.setItem(CLE_JOURNAL, JSON.stringify(l.slice(-60)))
  } catch {
    /* stockage indisponible */
  }
}
export function lireJournal(): { t: number; m: string }[] {
  try {
    return JSON.parse(localStorage.getItem(CLE_JOURNAL) ?? '[]')
  } catch {
    return []
  }
}
export function effacerJournal() {
  try {
    localStorage.removeItem(CLE_JOURNAL)
  } catch {
    /* ignoré */
  }
}
const court = (titre?: string) => (titre ?? '?').slice(0, 40)
const SEUIL_ECOUTE = 0.95 // au-delà de 95 %, l'épisode compte comme écouté

class Lecteur {
  private audio = new Audio()
  private idx?: Index
  private abonnes = new Set<() => void>()
  private derniereSauvegarde = 0
  private positionACharger: number | null = null
  /** L'utilisateur veut que ça joue (faux après une pause demandée ou le minuteur). */
  private veutJouer = false
  /** Épisode dont la fin a déjà été traitée (évite un double « suivant »). */
  private finTraitee?: string
  private dernierTemps = 0
  private immobileDepuis = 0
  private essaisReseau = 0
  etat: EtatLecteur = { enLecture: false, attente: false, temps: 0, duree: 0, minuteur: null }

  constructor() {
    this.audio.preload = 'metadata'
    const a = this.audio
    a.addEventListener('play', () => {
      this.finTraitee = undefined // on réécoute peut-être l'épisode qui vient de finir : sa prochaine fin compte
      this.maj({ enLecture: true, erreur: undefined })
    })
    a.addEventListener('pause', () => {
      this.maj({ enLecture: false })
      this.sauverPosition(true)
      // iOS met parfois en pause à la toute fin sans envoyer « ended » (publicités insérées, durée annoncée fausse).
      if (this.veutJouer && !a.ended && a.duration && a.currentTime >= a.duration - 1.5) {
        journal(`pause à la fin sans « ended » : ${court(this.etat.episode?.titre)}`)
        this.surFin()
      }
    })
    a.addEventListener('stalled', () => this.veutJouer && journal(`réseau lent (stalled) à ${Math.round(a.currentTime)} s`))
    a.addEventListener('waiting', () => this.maj({ attente: true }))
    a.addEventListener('playing', () => this.maj({ attente: false }))
    a.addEventListener('canplay', () => this.maj({ attente: false }))
    a.addEventListener('loadedmetadata', () => {
      if (this.positionACharger != null) {
        a.currentTime = this.positionACharger
        this.positionACharger = null
      }
      this.maj({ duree: a.duration })
      this.positionMediaSession()
    })
    a.addEventListener('durationchange', () => this.maj({ duree: a.duration }))
    a.addEventListener('timeupdate', () => this.surTemps())
    a.addEventListener('ended', () => this.surFin())
    a.addEventListener('error', () => {
      if (!a.src) return
      journal(`erreur audio ${a.error?.code ?? '?'} sur ${court(this.etat.episode?.titre)}${navigator.onLine ? '' : ' (hors ligne)'}`)
      // Une coupure réseau : on réessaie une fois, au même endroit.
      if (this.veutJouer && navigator.onLine && this.essaisReseau < 1 && this.etat.episode) {
        this.essaisReseau++
        const ep = this.etat.episode
        const t = a.currentTime
        setTimeout(() => {
          if (this.etat.episode?.id !== ep.id) return
          journal('nouvel essai après erreur')
          this.positionACharger = t > 5 ? t : null
          a.src = estTelecharge(ep.id) ? urlLocale(ep.id) : ep.audio
          this.lecture()
        }, 1500)
        return
      }
      this.maj({
        enLecture: false,
        attente: false,
        erreur: navigator.onLine ? 'Lecture impossible' : 'Pas de réseau et épisode non téléchargé',
      })
    })
    this.installerMediaSession()
    // Filet de sécurité : lecture figée à quelques secondes de la fin → on passe au suivant.
    setInterval(() => this.surveiller(), 2000)
    // L'app peut être fermée à tout moment : on note la position exacte en partant.
    const auRevoir = () => this.sauverPosition(true)
    addEventListener('pagehide', auRevoir)
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && auRevoir())
  }

  // ---------- abonnement React ----------
  abonner = (f: () => void) => (this.abonnes.add(f), () => void this.abonnes.delete(f))
  private maj(p: Partial<EtatLecteur>) {
    this.etat = { ...this.etat, ...p }
    this.abonnes.forEach((f) => f())
  }

  attacher(idx: Index) {
    this.idx = idx
  }

  // ---------- profils ----------
  /** Change de profil : on met l'autre en pause et on prépare là où ce profil s'était arrêté. */
  ouvrirProfil(profilId: string | undefined) {
    if (profilId === this.etat.profilId) return
    this.audio.pause()
    this.maj({ profilId, minuteur: null })
    const courant = profilId ? profil(profilId).courant : undefined
    const ep = courant ? this.idx?.episodes.get(courant) : undefined
    if (ep) this.charger(ep, false)
    else this.vider()
  }

  // ---------- commandes ----------
  /** Lance un épisode ; `suite` = épisodes à enchaîner ensuite. */
  jouer(episodeId: string, suite: string[]) {
    const pid = this.etat.profilId
    const ep = this.idx?.episodes.get(episodeId)
    if (!pid || !ep) return
    const aSuivre = (p: { aSuivre?: string[] }) => (p.aSuivre ?? []).filter((id) => id !== episodeId)
    if (this.etat.episode?.id === episodeId) {
      modifierProfil(pid, (p) => ({ file: suite, aSuivre: aSuivre(p) }))
      return void this.lecture()
    }
    modifierProfil(pid, (p) => ({ courant: episodeId, file: suite, aSuivre: aSuivre(p) }), true)
    this.charger(ep, true)
  }

  /** Ajoute un épisode à la file « À suivre » (ou l'en retire s'il y est déjà). */
  basculerSuite(episodeId: string) {
    const pid = this.etat.profilId
    const ep = this.idx?.episodes.get(episodeId)
    if (!pid || !ep) return
    const liste = profil(pid).aSuivre ?? []
    if (liste.includes(episodeId)) return this.retirerDeLaSuite(episodeId)
    if (!this.etat.episode) {
      // rien en cours : l'épisode est prêt dans le lecteur, sans démarrer
      modifierProfil(pid, () => ({ courant: episodeId }), true)
      return this.charger(ep, false)
    }
    if (this.etat.episode.id === episodeId) return
    modifierProfil(pid, () => ({ aSuivre: [...liste, episodeId] }), true)
  }

  retirerDeLaSuite(episodeId: string) {
    const pid = this.etat.profilId
    if (pid) modifierProfil(pid, (p) => ({ aSuivre: (p.aSuivre ?? []).filter((id) => id !== episodeId) }), true)
  }

  lecture(essai = 0) {
    if (!this.audio.src) return
    this.veutJouer = true
    const id = this.etat.episode?.id
    this.audio.play().catch((e) => {
      if (e?.name === 'AbortError') return
      journal(`lecture refusée (${e?.name ?? e}) : ${court(this.etat.episode?.titre)}${document.visibilityState === 'hidden' ? ' [écran éteint]' : ''}`)
      // iOS refuse parfois le premier play() du suivant : on réessaie une fois quand l'audio est prêt.
      if (essai === 0 && this.veutJouer) {
        const reessayer = () => this.etat.episode?.id === id && this.veutJouer && this.audio.paused && this.lecture(1)
        this.audio.addEventListener('canplay', reessayer, { once: true })
        setTimeout(reessayer, 1500)
        return
      }
      this.maj({ enLecture: false })
    })
  }
  pause() {
    this.veutJouer = false
    this.audio.pause()
  }
  basculer() {
    if (this.audio.paused) this.lecture()
    else this.pause()
  }
  reculer() {
    this.audio.currentTime = Math.max(0, this.audio.currentTime - RECUL)
    this.positionMediaSession()
  }
  /** Avance de 15 s ; près de la fin, on s'arrête juste avant pour que l'épisode se termine normalement. */
  avancer() {
    const a = this.audio
    if (!a.duration) return
    a.currentTime = Math.max(a.currentTime, Math.min(a.currentTime + RECUL, a.duration - 0.5))
    this.positionMediaSession()
  }
  chercher(t: number) {
    this.audio.currentTime = Math.max(0, Math.min(t, this.audio.duration || t))
    this.maj({ temps: this.audio.currentTime }) // le curseur suit sans attendre le prochain « timeupdate »
    this.positionMediaSession()
  }
  suivant(autoplay = true) {
    const pid = this.etat.profilId
    if (!pid) return
    const existe = (id: string) => !!this.idx?.episodes.has(id)
    const p = profil(pid)
    // D'abord la file choisie à la main, puis la suite de la liste d'où venait l'épisode.
    const manuelle = (p.aSuivre ?? []).filter(existe)
    const auto = p.file.filter(existe)
    const prochain = manuelle[0] ?? auto[0]
    const ep = prochain ? this.idx!.episodes.get(prochain)! : undefined
    if (!ep) {
      journal('plus rien à enchaîner (file vide)')
      this.pause()
      return
    }
    modifierProfil(pid, () => (manuelle.length ? { courant: ep.id, aSuivre: manuelle.slice(1) } : { courant: ep.id, file: auto.slice(1) }), true)
    this.charger(ep, autoplay)
  }

  definirMinuteur(m: Minuteur) {
    this.maj({ minuteur: m })
  }

  // ---------- interne ----------
  private vider() {
    this.audio.removeAttribute('src')
    this.audio.load()
    this.maj({ episode: undefined, temps: 0, duree: 0, enLecture: false, attente: false, erreur: undefined })
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null
  }

  private charger(ep: Episode, autoplay: boolean) {
    const pid = this.etat.profilId!
    if (autoplay) journal(`lance : ${court(ep.titre)}`)
    this.finTraitee = undefined
    this.essaisReseau = 0
    this.dernierTemps = -1
    this.immobileDepuis = Date.now()
    const p = profil(pid)
    const deja = p.ecoutes[ep.id] ? 0 : (p.positions[ep.id] ?? 0)
    this.positionACharger = deja > 5 ? deja - 2 : null // on recule de 2 s pour reprendre le fil
    this.audio.src = estTelecharge(ep.id) ? urlLocale(ep.id) : ep.audio
    this.maj({ episode: ep, temps: deja, duree: ep.duree ?? 0, attente: autoplay, erreur: undefined })
    this.metadataMediaSession(ep)
    if (autoplay) this.lecture()
    else this.audio.load()
  }

  private surTemps() {
    const a = this.audio
    this.maj({ temps: a.currentTime })
    this.sauverPosition()
    const m = this.etat.minuteur
    if (m?.type === 'minutes' && Date.now() >= m.fin) {
      this.maj({ minuteur: null })
      this.pause()
    }
  }

  private surveiller() {
    const a = this.audio
    if (!this.veutJouer || !a.src || !a.duration || !Number.isFinite(a.duration)) return
    const now = Date.now()
    if (a.currentTime !== this.dernierTemps) {
      this.dernierTemps = a.currentTime
      this.immobileDepuis = now
      return
    }
    if (now - this.immobileDepuis > 8000 && a.currentTime >= a.duration - 5) {
      journal(`bloqué à ${Math.round(a.currentTime)}/${Math.round(a.duration)} s : on passe au suivant`)
      this.immobileDepuis = now
      this.surFin()
    }
  }

  private sauverPosition(force = false) {
    const { profilId: pid, episode: ep } = this.etat
    if (!pid || !ep || !this.audio.duration) return
    const now = Date.now()
    if (!force && now - this.derniereSauvegarde < 5000) return
    this.derniereSauvegarde = now
    const t = this.audio.currentTime
    const fini = t / this.audio.duration >= SEUIL_ECOUTE
    modifierProfil(pid, (p) => ({
      positions: { ...p.positions, [ep.id]: t },
      ecoutes: fini && !p.ecoutes[ep.id] ? { ...p.ecoutes, [ep.id]: now } : p.ecoutes,
    }), force)
  }

  private surFin() {
    const { profilId: pid, episode: ep, minuteur } = this.etat
    if (ep && this.finTraitee === ep.id) return
    this.finTraitee = ep?.id
    journal(`fin : ${court(ep?.titre)}`)
    if (pid && ep) {
      modifierProfil(
        pid,
        (p) => {
          const positions = { ...p.positions }
          delete positions[ep.id]
          return { positions, ecoutes: { ...p.ecoutes, [ep.id]: Date.now() } }
        },
        true,
      )
    }
    if (minuteur?.type === 'episode') {
      // Minuteur « fin de l'épisode » : on prépare le suivant sans le lancer.
      this.veutJouer = false
      this.maj({ minuteur: null })
      this.suivant(false)
      return
    }
    this.suivant(true) // lecture enchaînée
  }

  // ---------- écran verrouillé, enceinte, « À l'écoute » ----------
  private installerMediaSession() {
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    const h = (action: MediaSessionAction, f: MediaSessionActionHandler) => {
      try {
        ms.setActionHandler(action, f)
      } catch {
        /* action non gérée par ce navigateur */
      }
    }
    h('play', () => this.lecture())
    h('pause', () => this.pause())
    h('seekbackward', () => this.reculer())
    h('previoustrack', () => this.reculer())
    h('nexttrack', () => this.suivant(true))
    h('seekto', (d) => d.seekTime != null && this.chercher(d.seekTime))
  }

  private metadataMediaSession(ep: Episode) {
    if (!('mediaSession' in navigator) || !this.idx) return
    const podcast = this.idx.podcasts.get(ep.podcastId)
    const image = this.idx.image(ep)
    navigator.mediaSession.metadata = new MediaMetadata({
      title: ep.titre,
      artist: podcast?.titre ?? '',
      album: 'Podcasts des enfants',
      artwork: image ? [{ src: image, sizes: '512x512' }] : [],
    })
  }

  private positionMediaSession() {
    const a = this.audio
    if (!('mediaSession' in navigator) || !a.duration || !Number.isFinite(a.duration)) return
    try {
      navigator.mediaSession.setPositionState({ duration: a.duration, position: Math.min(a.currentTime, a.duration), playbackRate: 1 })
    } catch {
      /* ignoré */
    }
  }
}

export const lecteur = new Lecteur()

export function useLecteur(): EtatLecteur {
  return useSyncExternalStore(lecteur.abonner, () => lecteur.etat)
}

// ---------- ordre de lecture ----------

/** Épisodes d'un podcast dans l'ordre d'affichage : série = du 1er au dernier, sinon les plus récents d'abord. */
export function episodesDuPodcast(idx: Index, podcastId: string): Episode[] {
  const liste = idx.parPodcast.get(podcastId) ?? []
  return idx.podcasts.get(podcastId)?.serie ? [...liste].reverse() : liste
}

/** Épisodes d'un groupe dans l'ordre de lecture : par numéro (calendrier de l'Avent…), puis par date. */
export function episodesDuGroupe(idx: Index, podcastId: string, groupeId: string): Episode[] {
  return (idx.parPodcast.get(podcastId) ?? [])
    .filter((e) => e.groupe === groupeId)
    .sort((a, b) => (a.numero ?? 0) - (b.numero ?? 0) || (a.date ?? '').localeCompare(b.date ?? ''))
}

/** Ce qui suit un épisode dans sa liste : c'est la file de lecture enchaînée. */
export function suiteDe(liste: Episode[], episodeId: string): string[] {
  const i = liste.findIndex((e) => e.id === episodeId)
  return liste.slice(i + 1, i + 31).map((e) => e.id)
}

/**
 * Les prochains épisodes probables d'un profil (pour « Pour la route ») :
 * l'épisode en cours et sa file, puis le plus récent non écouté de chaque podcast visible, à tour de rôle.
 */
export function prochainsEpisodes(idx: Index, profilId: string, podcastsVisibles: string[], n: number): Episode[] {
  const p = profil(profilId)
  const res: Episode[] = []
  const pris = new Set<string>()
  const ajouter = (id: string | undefined) => {
    const ep = id ? idx.episodes.get(id) : undefined
    if (ep && !pris.has(ep.id) && !p.ecoutes[ep.id] && res.length < n) {
      res.push(ep)
      pris.add(ep.id)
    }
  }
  ajouter(p.courant)
  ;(p.aSuivre ?? []).forEach(ajouter)
  p.file.slice(0, 2).forEach(ajouter)
  const files = podcastsVisibles.map((id) => episodesDuPodcast(idx, id).filter((e) => !p.ecoutes[e.id]))
  for (let rang = 0; res.length < n && files.some((f) => f.length > rang); rang++) for (const f of files) ajouter(f[rang]?.id)
  return res
}
