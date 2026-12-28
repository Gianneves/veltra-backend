import {
  BeforeInsert,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';

@Entity('exercise_catalog_items')
@Index('UQ_exercise_catalog_items_source_id', ['sourceId'], {
  unique: true,
})
export class ExerciseCatalogItem {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'varchar' })
  sourceId!: string;

  @Column({ type: 'varchar' })
  name!: string;

  @Column({ type: 'varchar' })
  attribution!: string;

  @Column({ type: 'varchar' })
  author!: string;

  @Column({ type: 'varchar' })
  license!: string;

  @Column({ type: 'varchar' })
  imageAttribution!: string;

  @Column({ type: 'varchar' })
  imageAuthor!: string;

  @Column({ type: 'varchar' })
  imageLicense!: string;

  @Column({ type: 'bytea', select: false })
  imageData!: Buffer;

  @Column({ type: 'varchar' })
  imageContentType!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt?: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt?: Date;

  @BeforeInsert()
  generateId() {
    if (!this.id) this.id = uuidv7();
  }
}
