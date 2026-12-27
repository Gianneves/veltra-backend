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

@Entity('body_measurements')
@Index('UQ_body_measurements_user_date', ['userId', 'date'], { unique: true })
export class BodyMeasurement {
  @PrimaryColumn('uuid')
  id!: string;

  @Column('uuid')
  userId!: string;

  @Column({ type: 'date' })
  date!: string;

  @Column({ type: 'double precision', nullable: true })
  weightKg!: number | null;

  @Column({ type: 'double precision', nullable: true })
  heightCm!: number | null;

  @Column({ type: 'double precision', nullable: true })
  waistCm!: number | null;

  @Column({ type: 'double precision', nullable: true })
  hipCm!: number | null;

  @Column({ type: 'double precision', nullable: true })
  armCm!: number | null;

  @Column({ type: 'double precision', nullable: true })
  thighCm!: number | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt?: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt?: Date;

  @BeforeInsert()
  generateId() {
    if (!this.id) this.id = uuidv7();
  }
}
