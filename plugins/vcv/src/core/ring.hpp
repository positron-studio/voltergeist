// A bounded lock-free ring for exactly one producer thread and one consumer thread.
// No allocation after construction, no lock: the network thread writes, the audio thread reads (or the reverse).
#pragma once
#include <atomic>
#include <cstddef>
#include <cstdint>

namespace vgr {

template <typename T, size_t N>
class SpscRing {
  static_assert(N >= 2 && (N & (N - 1)) == 0, "N must be a power of two");

 public:
  // Producer side. slot() is null when the ring is full; fill it, then commit().
  T* slot() {
    size_t h = head_.load(std::memory_order_relaxed);
    if (h - tail_.load(std::memory_order_acquire) >= N) return nullptr;
    return &buf_[h & (N - 1)];
  }
  void commit() { head_.store(head_.load(std::memory_order_relaxed) + 1, std::memory_order_release); }
  bool push(const T& v) {
    T* s = slot();
    if (!s) return false;
    *s = v;
    commit();
    return true;
  }

  // Consumer side. front() is null when empty; read it, then release().
  T* front() {
    size_t t = tail_.load(std::memory_order_relaxed);
    if (head_.load(std::memory_order_acquire) == t) return nullptr;
    return &buf_[t & (N - 1)];
  }
  void release() { tail_.store(tail_.load(std::memory_order_relaxed) + 1, std::memory_order_release); }
  bool pop(T& v) {
    T* s = front();
    if (!s) return false;
    v = *s;
    release();
    return true;
  }

  size_t capacity() const { return N; }

 private:
  // Padding keeps the two indices on separate cache lines without over-aligned new (C++11 safe).
  std::atomic<size_t> head_{0};
  char pad0_[64];
  std::atomic<size_t> tail_{0};
  char pad1_[64];
  T buf_[N];
};

}  // namespace vgr
