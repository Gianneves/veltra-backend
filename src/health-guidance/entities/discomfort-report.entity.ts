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
import { CoachConversation } from 'src/coach/entities/coach-conversation.entity';
import { CoachMessage } from 'src/coach/entities/coach-message.entity';
import { TrainingSession } from 'src/training-plans/entities/training-session.entity';
import { v7 as uuidv7 } from 'uuid';
import type { HealthRisk } from '../health-risk';

export type DiscomfortReportStatus =
  | 'guidance'
  | 'awaiting_return'
  | 'awaiting_follow_up'
  | 'closed';

@Entity('discomfort_reports')
@Index('IDX_discomfort_reports_user_status', ['userId', 'status'])
@Index('IDX_discomfort_reports_conversation', ['conversationId'])
export class DiscomfortReport {
  @PrimaryColumn('uuid')
  id!: string;

  @Column('uuid')
  userId!: string;

  @Column('uuid')
  conversationId!: string;

  @Column({ type: 'varchar' })
  status!: DiscomfortReportStatus;

  @Column({ type: 'varchar', nullable: true })
  risk?: HealthRisk | null;

  @Column('uuid', { nullable: true })
  returnSessionId?: string | null;

  @Column('uuid', { nullable: true })
  guidanceMessageId?: string | null;

  @Column('uuid', { nullable: true })
  followUpMessageId?: string | null;

  @Column({ type: 'jsonb', nullable: true })
  decisions?: object[] | null;

  @Column({ type: 'timestamptz', nullable: true })
  followUpAskedAt?: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  followUpAnsweredAt?: Date | null;

  @ManyToOne(() => CoachConversation, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'conversationId' })
  conversation!: CoachConversation;

  @ManyToOne(() => TrainingSession, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'returnSessionId' })
  returnSession?: TrainingSession | null;

  @ManyToOne(() => CoachMessage, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'guidanceMessageId' })
  guidanceMessage?: CoachMessage | null;

  @ManyToOne(() => CoachMessage, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'followUpMessageId' })
  followUpMessage?: CoachMessage | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt?: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt?: Date;

  @BeforeInsert()
  generateId() {
    this.id = uuidv7();
  }
}
