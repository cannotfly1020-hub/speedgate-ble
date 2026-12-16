#include "gate_link.h"

void GateLink::begin() {}

bool GateLink::poll(GateEvent &event) {
  (void)event;
  return false;
}

void GateLink::notifyLocalBreak(int64_t edgeUs) { (void)edgeUs; }
