import mongoose, { Schema } from 'mongoose';

const feedbackSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    rating: { type: Number, min: 1, max: 5, required: true },
    message: { type: String, required: true, maxlength: 500 },
    page: { type: String, default: '/' },
  },
  { timestamps: true }
);

export const Feedback = mongoose.models.Feedback || mongoose.model('Feedback', feedbackSchema);
