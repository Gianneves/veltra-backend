import {
  BeforeInsert,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { StrengthWorkoutExercise } from './strength-workout-exercise.entity';

@Entity('strength_workouts')
@Index('UQ_strength_workouts_user_date', ['userId', 'date'], {
  unique: true,
})
export class StrengthWorkout {
  @PrimaryColumn('uuid')
  id!: string;

  @Column('uuid')
  userId!: string;

  @Column({ type: 'varchar' })
  date!: string;

  @Column({ type: 'varchar' })
  name!: string;

  @Column({ type: 'boolean', default: false })
  completed!: boolean;

  @OneToMany(() => StrengthWorkoutExercise, (exercise) => exercise.workout)
  exercises?: StrengthWorkoutExercise[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt?: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt?: Date;

  @BeforeInsert()
  generateId() {
    if (!this.id) this.id = uuidv7();
  }
}
