export function getOnConflictProductTable(): string {
  return `bigal_onconflict_product_${process.pid}`;
}
