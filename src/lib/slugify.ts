export function slugify(value: string): string {
  const slug = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  return slug || 'comercio';
}

/**
 * Normaliza un hostname ingresado por el superadmin.
 * Acepta "https://Tienda.com/ruta" y devuelve "tienda.com".
 */
export function normalizeHostname(input: string): string {
  let value = input.trim().toLowerCase();

  if (value.includes('://')) {
    try {
      value = new URL(value).hostname;
    } catch {
      // Si no es una URL válida, seguimos con la limpieza manual.
    }
  }

  return value.split('/')[0]?.split(':')[0]?.replace(/\.$/, '') ?? '';
}
