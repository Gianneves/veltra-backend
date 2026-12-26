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
import type { CoachUpdateKind } from '../coach-updates.service';

@Entity('coach_update_marks')
@Index(
  'UQ_coach_update_marks_user_kind_content',
  ['userId', 'kind', 'contentId'],
  {
    unique: true,
  },
)
@Index('IDX_coach_update_marks_user', ['userId'])
export class CoachUpdateMark {
  @PrimaryColumn('uuid')
  id!: string;

  @Column('uuid')
  userId!: string;

  @Column({ type: 'varchar' })
  kind!: CoachUpdateKind;

  @Column('uuid')
  contentId!: string;

  @Column({ type: 'varchar' })
  version!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt?: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt?: Date;

  @BeforeInsert()
  generateId() {
    if (!this.id) this.id = uuidv7();
  }
}
