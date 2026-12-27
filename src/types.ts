export type ProfilCatalogue = { id: string; nom: string; avatar: string; couleur: string }

export type Podcast = {
  id: string
  titre: string
  appleId: number | null
  profils: string[]
  image: string | null
  feedUrl: string | null
  statut: 'ok' | 'erreur' | 'sans-flux'
  message?: string
  nbEpisodes: number
  serie?: boolean
  /** Rangement des épisodes (ex. « Noël 2024 »), défini par la règle `groupes` de podcasts.json. */
  groupes?: GroupeEpisodes[]
}

export type GroupeEpisodes = { id: string; titre: string; emoji: string | null; nb: number; image: string | null }

export type Episode = {
  id: string
  podcastId: string
  titre: string
  date: string | null
  duree: number | null
  audio: string
  type: string
  taille: number | null
  image?: string
  /** bande-annonce, extrait, programme du mois : masqué par défaut */
  annonce?: true
  /** id du groupe (podcasts avec `groupes`) et ordre de lecture dans ce groupe */
  groupe?: string
  numero?: number | null
}

export type Catalogue = {
  genereLe: string
  depot: string | null
  profils: ProfilCatalogue[]
  podcasts: Podcast[]
  episodes: Episode[]
}

export type Suggestion = { appleId: number; titre: string; producteur: string; image: string | null; resume: string }
