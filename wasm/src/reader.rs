//! Reads the flat f64 buffers JavaScript writes: scene uploads, raycast queries and the floor lighting's input. Counts and
//! flags are f64s too; paths are a count, then each path's point count and coordinates.
//!
//! A buffer laid out differently from what the crate reads (JavaScript and the crate from different builds) is read without
//! trapping: past its end every value is NaN, and a count larger than the values left reads as 0, since each counted item
//! takes at least one value. `is_exactly_read` then tells whether the layouts agreed.

use crate::geometry::Path;

pub struct Reader<'a> {
	data: &'a [f64],
	at: usize,
	is_misread: bool,
}

impl<'a> Reader<'a> {
	pub fn new(data: &'a [f64]) -> Self {
		Reader { data, at: 0, is_misread: false }
	}

	/// The next value.
	pub fn value(&mut self) -> f64 {
		let value = self.data.get(self.at).copied().unwrap_or(f64::NAN);
		self.at += 1;
		value
	}

	fn remaining(&self) -> usize {
		self.data.len().saturating_sub(self.at)
	}

	/// How many items follow.
	pub fn count(&mut self) -> usize {
		let count = self.value();
		if count >= 0.0 && count <= self.remaining() as f64 {
			return count as usize;
		}
		self.is_misread = true;
		0
	}

	/// A whole number that counts nothing after it: a slot, a kind, a type index, how many levels a scene has.
	pub fn whole_number(&mut self) -> usize {
		self.value() as usize
	}

	pub fn flag(&mut self) -> bool {
		self.value() != 0.0
	}

	/// A document or primitive index, or -1 for none.
	pub fn index(&mut self) -> i32 {
		self.value() as i32
	}

	/// The next `length` values, fewer where the buffer ends first.
	pub fn take(&mut self, length: usize) -> &'a [f64] {
		let start = self.at.min(self.data.len());
		let end = self.at.saturating_add(length).min(self.data.len());
		self.at = self.at.saturating_add(length);
		&self.data[start..end]
	}

	pub fn array<const LENGTH: usize>(&mut self) -> [f64; LENGTH] {
		std::array::from_fn(|_| self.value())
	}

	/// A count, then that many f64s.
	pub fn list(&mut self) -> Vec<f64> {
		let length = self.count();
		self.take(length).to_vec()
	}

	/// A count, then that many indices.
	pub fn indices(&mut self) -> Vec<i32> {
		let length = self.count();
		self.take(length).iter().map(|&value| value as i32).collect()
	}

	/// A count, or -1 for none, then that many indices.
	pub fn optional_indices(&mut self) -> Option<Vec<i32>> {
		let count = self.value();
		if !(count >= 0.0) {
			return None;
		}
		if count > self.remaining() as f64 {
			self.is_misread = true;
			return None;
		}
		Some(self.take(count as usize).iter().map(|&value| value as i32).collect())
	}

	pub fn paths(&mut self) -> Vec<Path> {
		let count = self.count();
		(0..count)
			.map(|_| {
				let points = self.count();
				self.take(points * 2).to_vec()
			})
			.collect()
	}

	/// Whether every value was read, no more and no fewer: false when the buffer was written in a layout the crate does not read.
	pub fn is_exactly_read(&self) -> bool {
		!self.is_misread && self.at == self.data.len()
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_buffer_read_to_its_end_is_exactly_read() {
		let data = [2.0, 1.0, 2.0, 7.0];
		let mut reader = Reader::new(&data);
		assert_eq!(reader.list(), vec![1.0, 2.0]);
		assert!(!reader.is_exactly_read(), "a value is left");
		assert_eq!(reader.whole_number(), 7);
		assert!(reader.is_exactly_read());
	}

	#[test]
	fn reading_past_the_end_gives_nan_and_counts_too_large_read_as_zero_without_trapping() {
		let data = [5.0, 1.0];
		let mut reader = Reader::new(&data);
		assert!(reader.paths().is_empty());
		assert_eq!(reader.value(), 1.0);
		assert!(reader.value().is_nan());
		assert_eq!(reader.array::<2>().map(f64::is_nan), [true, true]);
		assert!(reader.take(3).is_empty());
		assert!(!reader.is_exactly_read());
	}
}
