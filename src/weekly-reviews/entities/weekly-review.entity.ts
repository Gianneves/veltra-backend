import {
  BeforeInsert,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { TrainingPlan } from 'src/training-plans/entities/training-plan.entity';
import { v7 as uuidv7 } from 'uuid';
import type {
  WeeklyReviewContent,
  WeeklyReviewDecision,
  WeeklyReviewProposal,
} from '../weekly-review-context';

export type WeeklyReviewStatus = 'pending' | 'partial' | 'final' | 'failed';

@Entity('weekly_reviews')
@Index('UQ_weekly_reviews_planId', ['planId'], { unique: true })
@Index('IDX_weekly_reviews_user_week', ['userId', 'weekStart'])
export class WeeklyReview {
  @PrimaryColumn('uuid')
  id!: string;

  @Column('uuid')
  userId!: string;

  @Column('uuid')
  planId!: string;

  @Column()
  weekStart!: string;

  @Column()
  status!: WeeklyReviewStatus;

  @Column({ type: 'jsonb', nullable: true })
  content?: WeeklyReviewContent | null;

  @Column({ type: 'jsonb', nullable: true })
  proposals?: WeeklyReviewProposal[] | null;

  @Column({ type: 'jsonb', nullable: true })
  decisions?: WeeklyReviewDecision[] | null;

  @Column({ type: 'jsonb', nullable: true })
  includedActivityIds?: string[] | null;

  @Column({ type: 'varchar', nullable: true })
  inputHash?: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  generatedAt?: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  finalizedAt?: Date | null;

  @ManyToOne(() => TrainingPlan, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'planId' })
  plan?: TrainingPlan;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt?: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt?: Date;

  @BeforeInsert()
  generateId() {
    if (!this.id) this.id = uuidv7();
  }
}
