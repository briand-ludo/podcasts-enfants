// Sauvegarde / restauration de ce qui n'existe que sur l'iPhone : prénoms, photos, positions, épisodes
// écoutés, réglages. Le fichier part là où le parent le décide (Fichiers, AirDrop…), jamais ailleurs.
// La clé GitHub et les épisodes téléchargés n'y sont pas.
import { remplacerProfils, tousLesProfils, type EtatProfil } from './store'

const FORMAT = 'podcasts-enfants'

export async function exporter() {
  const contenu = JSON.stringify({ format: FORMAT, version: 1, date: new Date().toISOString(), profils: tousLesProfils() })
  const nom = `podcasts-enfants-${new Date().toISOString().slice(0, 10)}.json`
  const fichier = new File([contenu], nom, { type: 'application/json' })
  // Sur iPhone, la feuille de partage permet « Enregistrer dans Fichiers » ou AirDrop.
  if (navigator.canShare?.({ files: [fichier] })) {
    try {
      await navigator.share({ files: [fichier] })
      return
    } catch (e) {
      if ((e as Error).name === 'AbortError') return // partage annulé
    }
  }
  const url = URL.createObjectURL(fichier)
  const a = document.createElement('a')
  a.href = url
  a.download = nom
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const objet = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const texte = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? v : undefined)
const liste = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const table = <T>(v: unknown, type: 'number' | 'boolean') => Object.fromEntries(Object.entries(objet(v)).filter(([, x]) => typeof x === type)) as Record<string, T>

/** Lit une sauvegarde en ne gardant que ce qui a la bonne forme. */
export function lireSauvegarde(contenu: string): { date: string; profils: Record<string, EtatProfil> } {
  let brut: Record<string, unknown> = {}
  try {
    brut = objet(JSON.parse(contenu))
  } catch {
    /* refusé juste après */
  }
  if (brut.format !== FORMAT || brut.version !== 1) throw new Error("Ce fichier n'est pas une sauvegarde de l'app.")
  const profils: Record<string, EtatProfil> = {}
  for (const [id, v] of Object.entries(objet(brut.profils))) {
    const p = objet(v)
    const photo = texte(p.photo, 2_000_000)
    profils[id] = {
      nom: texte(p.nom, 100),
      avatar: texte(p.avatar, 20),
      photo: photo?.startsWith('data:image/') ? photo : undefined,
      visibilite: table<boolean>(p.visibilite, 'boolean'),
      positions: table<number>(p.positions, 'number'),
      ecoutes: table<number>(p.ecoutes, 'number'),
      courant: texte(p.courant, 100),
      file: liste(p.file),
      aSuivre: liste(p.aSuivre),
      debut: typeof p.debut === 'number' ? p.debut : undefined,
    }
  }
  if (!Object.keys(profils).length) throw new Error('Cette sauvegarde est vide.')
  return { date: texte(brut.date, 40) ?? '', profils }
}

export const restaurer = (profils: Record<string, EtatProfil>) => remplacerProfils(profils)
