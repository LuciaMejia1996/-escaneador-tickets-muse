// Longitudes máximas compartidas: el servidor las valida y el
// formulario las aplica como maxLength.
export const LIMITS = {
  filename: 200,
  empresa: 120,
  tipo: 60,
  numero: 80,
  total: 40,
  nif: 20,
  codigo: 20,
} as const;
