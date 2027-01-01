import { column, Entity, primaryColumn, table, updateDateColumn, versionColumn } from '../../src/index.js';

import { getOnConflictProductTable } from './onConflictTableNames.js';

@table({ name: getOnConflictProductTable() })
export class OnConflictProduct extends Entity {
  @primaryColumn({ type: 'integer' })
  public id!: number;

  @column({ type: 'string', required: true })
  public name!: string;

  @column({ type: 'string', required: true })
  public email!: string;

  @updateDateColumn()
  public updatedAt!: Date;

  @versionColumn({ type: 'integer', required: true })
  public version!: number;
}
