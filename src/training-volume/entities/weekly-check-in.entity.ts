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
import type { WeeklyCheckInLevel } from '../training-volume-rules';

@Entity('weekly_checkins')
@Index('UQ_weekly_checkins_user_week', ['userId', 'weekStart'], {
  unique: true,
})
export class WeeklyCheckIn {
  @PrimaryColumn('uuid')
  id!: string;

  @Column('uuid')
  userId!: string;

  @Column({ type: 'varchar' })
  weekStart!: string;

  @Column({ type: 'varchar' })
  level!: WeeklyCheckInLevel;

  @Column({ type: 'varchar', nullable: true })
  note?: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt?: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt?: Date;

  @BeforeInsert()
  generateId() {
    if (!this.id) this.id = uuidv7();
  }
}
